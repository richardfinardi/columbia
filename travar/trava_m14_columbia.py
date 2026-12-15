"""Trava temporaria dos modulos M14 e V31 do CPS. PostgreSQL; sem DDL ao importar."""
import hashlib
import hmac
import json
import logging
import threading
import time
from pathlib import Path

from fastapi import APIRouter, Body, HTTPException, Request
from fastapi.responses import JSONResponse
from conexao import get_conn

router = APIRouter(tags=["Trava M14 Columbia"])
LOG = logging.getLogger("columbia.trava_m14")
SECRET = Path(__file__).resolve().with_name("trava_m14.secret.json")
STATE = "public.rf_columbia_trava_m14"
ALLOWED = "(cod_modulo = 'M14' AND btrim(acao::text) IN ('10','20','30'))"
# V31 do usuario 98 fica inteiramente fora do escopo de escrita e restauracao.
# Escopos anteriores permanecem disponiveis apenas para restaurar backups ativos.
SCOPE = "m14_v31_exc98"
FILTERS = {
    SCOPE: "(cod_modulo = 'M14' OR (cod_modulo = 'V31' AND cod_usuario <> 98))",
    "geral": "cod_modulo = 'M14'",
    "usuario_71": "cod_modulo = 'M14' AND btrim(cod_usuario::text) = '71'",
}
ORIGINS = {"https://consultoriarf.net", "https://www.consultoriarf.net"}
_guard = threading.Lock()
_failures = []
ITERATIONS = 600000

def _authenticate(request, payload):
    origin = request.headers.get("origin")
    if origin and origin not in ORIGINS:
        raise HTTPException(403, "Origem nao autorizada.")
    password = payload.get("senha") if isinstance(payload, dict) else None
    with _guard:
        now = time.monotonic()
        _failures[:] = [t for t in _failures if now - t < 60]
        if len(_failures) >= 5:
            raise HTTPException(429, "Muitas tentativas. Aguarde 60 segundos.")
        try:
            cfg = json.loads(SECRET.read_text(encoding="utf-8"))
            salt = bytes.fromhex(cfg["salt"])
            expected = bytes.fromhex(cfg["hash"])
            if len(salt) != 32 or len(expected) != 32:
                raise ValueError("Invalid configuration")
        except (OSError, ValueError, KeyError, TypeError):
            raise HTTPException(503, "Senha administrativa ainda nao configurada.")
        valid = False
        if isinstance(password, str) and len(password) == 20:
            actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, ITERATIONS)
            valid = hmac.compare_digest(actual, expected)
        if not valid:
            _failures.append(now)
            raise HTTPException(401, "Senha incorreta.")
        _failures.clear()

def _snapshot(cur, scope=SCOPE):
    FILTER = FILTERS[scope]
    cur.execute(f"""
        SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)), '[]'::jsonb)::text
        FROM cniveis_modulos t WHERE {FILTER}
    """)
    return cur.fetchone()[0]

def _existing(cur):
    cur.execute("SELECT to_regclass(%s)", (STATE,))
    if cur.fetchone()[0] is None:
        return None
    cur.execute(f"""
        SELECT id, travado_em, jsonb_array_length(original),
               jsonb_array_length(removidas), esperado::text, original::text,
               COALESCE(to_jsonb(s)->>'escopo', 'geral')
        FROM {STATE} s WHERE destravado_em IS NULL ORDER BY id DESC LIMIT 1
    """)
    row = cur.fetchone()
    if row and row[6] not in FILTERS:
        raise HTTPException(409, "Existe uma trava ativa de escopo desconhecido. Operacao recusada.")
    return row

def _counts(cur, scope=SCOPE):
    FILTER = FILTERS[scope]
    cur.execute(f"""
        SELECT count(*), count(*) FILTER (WHERE {ALLOWED}),
               count(*) FILTER (WHERE cod_modulo = 'M14' AND (acao IS NULL OR btrim(acao::text) !~ '^[0-9]+
        FROM cniveis_modulos WHERE {FILTER}
    """)
    total, allowed, invalid = cur.fetchone()
    return int(total), int(allowed), int(invalid)

def _status(cur):
    active = _existing(cur)
    scope = active[6] if active else SCOPE
    total, allowed, invalid = _counts(cur, scope)
    drift = bool(active and _snapshot(cur, scope) != active[4])
    # Quantidades por modulo dentro do escopo (usuario 98 excluido da V31).
    cur.execute(f"""
        SELECT cod_modulo, count(*), count(*) FILTER (WHERE NOT ({ALLOWED}))
        FROM cniveis_modulos WHERE {FILTERS[scope]} GROUP BY cod_modulo
    """)
    details = {r[0]: {"atuais": int(r[1]), "suspensos": int(r[2])} for r in cur.fetchall()}
    if active:
        cur.execute(f"""
            SELECT x.rowdata->>'cod_modulo', count(*)
            FROM {STATE} s CROSS JOIN LATERAL jsonb_array_elements(s.removidas) x(rowdata)
            WHERE s.id = %s GROUP BY 1
        """, (active[0],))
        for module in details:
            details[module]["suspensos"] = 0
        for module, count in cur.fetchall():
            details.setdefault(module, {"atuais": 0})["suspensos"] = int(count)
    cur.execute("SELECT count(*) FROM cniveis_modulos WHERE cod_modulo = 'V31' AND cod_usuario = 98")
    exception_count = int(cur.fetchone()[0])
    return {
        "modulos": details,
        "v31_usuario_98": exception_count,
        "escopo": SCOPE,
        "escopo_ativo": active[6] if active else None,
        "trava_id": int(active[0]) if active else None,
        "travado": active is not None,
        "travado_em": active[1].isoformat() if active else None,
        "registros_originais": int(active[2]) if active else total,
        "registros_removidos": int(active[3]) if active else total - allowed,
        "registros_atuais": total,
        "acoes_fora": total - allowed,
        "formato_invalido": invalid > 0,
        "divergencia": drift,
    }

def _create_state(cur):
    cur.execute(f"""
        CREATE TABLE IF NOT EXISTS {STATE} (
            id bigserial PRIMARY KEY,
            travado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
            destravado_em timestamptz,
            original jsonb NOT NULL,
            esperado jsonb NOT NULL,
            removidas jsonb NOT NULL
        )
    """)
    cur.execute(f"ALTER TABLE {STATE} ADD COLUMN IF NOT EXISTS escopo text NOT NULL DEFAULT 'geral'")
    cur.execute(f"REVOKE ALL ON TABLE {STATE} FROM PUBLIC")
    cur.execute(f"""
        CREATE UNIQUE INDEX IF NOT EXISTS rf_columbia_m14_uma_trava
        ON {STATE} ((1)) WHERE destravado_em IS NULL
    """)

def _check_write_safety(cur):
    # Nao permitir efeitos em cascata em outras tabelas sem revisar o schema CPS.
    cur.execute("""
        SELECT conname FROM pg_constraint
        WHERE contype = 'f' AND confrelid = 'cniveis_modulos'::regclass
          AND confdeltype IN ('c','n','d')
    """)
    if cur.fetchall():
        raise HTTPException(409, "Existem chaves estrangeiras com efeito em cascata. Revise a estrutura antes de alterar as permissoes.")
    cur.execute("""
        SELECT tgname FROM pg_trigger
        WHERE tgrelid = 'cniveis_modulos'::regclass AND NOT tgisinternal
          AND tgenabled <> 'D' AND (tgtype::int & 12) <> 0
    """)
    if cur.fetchall():
        raise HTTPException(409, "Existem triggers de INSERT/DELETE em CNIVEIS_MODULOS. Revise a estrutura antes de alterar M14.")

def _lock(cur):
    FILTER = FILTERS[SCOPE]
    _check_write_safety(cur)
    if _existing(cur):
        raise HTTPException(409, "Existe uma trava ativa. Restaure-a antes de iniciar outra.")
    total, allowed, invalid = _counts(cur)
    if not total:
        raise HTTPException(409, "Nenhum registro no escopo M14/V31 encontrado.")
    if invalid:
        raise HTTPException(409, "Formato de ACAO inesperado. Nenhuma alteracao executada.")
    _create_state(cur)
    cur.execute(f"""
        INSERT INTO {STATE} (escopo, original, esperado, removidas)
        SELECT %s, COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)), '[]'::jsonb),
               COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t))
                        FILTER (WHERE {ALLOWED}), '[]'::jsonb),
               COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t))
                        FILTER (WHERE NOT ({ALLOWED})), '[]'::jsonb)
        FROM cniveis_modulos t WHERE {FILTER}
    """, (SCOPE,))
    active = _existing(cur)
    cur.execute(f"DELETE FROM cniveis_modulos WHERE {FILTER} AND NOT ({ALLOWED})")
    if cur.rowcount != total - allowed or _snapshot(cur) != active[4]:
        raise HTTPException(409, "Validacao da trava falhou. Operacao revertida.")
    LOG.info("M14/V31: trava id=%s, registros removidos=%s", active[0], active[3])

def _unlock(cur, expected_id):
    _check_write_safety(cur)
    active = _existing(cur)
    if not active:
        raise HTTPException(409, "Nao existe trava ativa.")
    if type(expected_id) is not int or expected_id != active[0]:
        raise HTTPException(409, "A trava mudou desde a consulta. Atualize a tela.")
    scope = active[6]
    # Confere tambem o escopo de cada linha do backup antes de inserir.
    cur.execute(f"""
        SELECT EXISTS (
          SELECT 1 FROM {STATE} s CROSS JOIN LATERAL jsonb_array_elements(s.removidas) x(rowdata)
          WHERE s.id = %s AND (
            NOT COALESCE(
                (x.rowdata->>'cod_modulo' = 'M14'
                  AND (%s <> 'usuario_71' OR btrim(x.rowdata->>'cod_usuario') = '71')
                  AND btrim(x.rowdata->>'acao') NOT IN ('10','20','30'))
                OR
                (%s = 'm14_v31_exc98' AND x.rowdata->>'cod_modulo' = 'V31'
                  AND btrim(x.rowdata->>'cod_usuario') <> '98'),
                FALSE
            )
          )
        )
    """, (active[0], scope, scope))
    if cur.fetchone()[0]:
        raise HTTPException(409, "Backup possui registros fora do escopo original. Restauracao recusada.")
    if _snapshot(cur, scope) != active[4]:
        raise HTTPException(409, "As permissoes no escopo ativo foram alteradas fora da ferramenta. Backup preservado; restauracao bloqueada para nao sobrescrever alteracoes.")
    # Colunas reais da tabela, incluindo identidade; colunas geradas sao recalculadas.
    cur.execute("""
        SELECT attname FROM pg_attribute
        WHERE attrelid = 'cniveis_modulos'::regclass AND attnum > 0
          AND NOT attisdropped AND attgenerated = ''
        ORDER BY attnum
    """)
    cols = ", ".join('"' + r[0].replace('"', '""') + '"' for r in cur.fetchall())
    if not cols:
        raise HTTPException(409, "Estrutura da tabela nao reconhecida.")
    cur.execute(f"""
        INSERT INTO cniveis_modulos ({cols}) OVERRIDING SYSTEM VALUE
        SELECT {cols}
        FROM jsonb_populate_recordset(NULL::cniveis_modulos,
             (SELECT removidas FROM {STATE} WHERE id = %s AND escopo = %s))
    """, (active[0], scope))
    if cur.rowcount != active[3] or _snapshot(cur, scope) != active[5]:
        raise HTTPException(409, "Restauracao nao corresponde ao backup. Operacao revertida.")
    cur.execute(f"UPDATE {STATE} SET destravado_em = clock_timestamp() WHERE id = %s", (active[0],))
    LOG.info("M14/V31: restaurado id=%s, registros=%s", active[0], active[3])

def _execute(operation, expected_id=None):
    conn = None
    try:
        conn = get_conn()
        conn.autocommit = False
        with conn.cursor() as cur:
            cur.execute("SELECT current_setting('server_version_num')::int")
            if cur.fetchone()[0] < 120000:
                raise HTTPException(409, "PostgreSQL 12 ou superior necessario para restauracao segura.")
            cur.execute("SET LOCAL lock_timeout = '5s'")
            cur.execute("SET LOCAL statement_timeout = '30s'")
            # A mesma trava serializa operacoes entre processos e impede escrita
            # concorrente na tabela ate o commit. Nao ha trava durante o recesso.
            cur.execute("LOCK TABLE cniveis_modulos IN SHARE ROW EXCLUSIVE MODE")
            if operation == "travar":
                _lock(cur)
            elif operation == "destravar":
                _unlock(cur, expected_id)
            result = _status(cur)
        if operation == "status":
            conn.rollback()
        else:
            conn.commit()
        return result
    except HTTPException:
        if conn is not None:
            conn.rollback()
        raise
    except Exception:
        if conn is not None:
            conn.rollback()
        LOG.exception("Falha na operacao M14/V31: %s", operation)
        raise HTTPException(503, "Operacao nao concluida. Nenhuma alteracao parcial foi gravada. Verifique o log da API.")
    finally:
        if conn is not None:
            conn.close()

@router.post("/trava-m14-v31/{operacao}")
@router.post("/producao/trava-m14-v31/{operacao}")
def trava_m14(operacao: str, request: Request, payload: dict = Body(...)):
    if operacao not in ("status", "travar", "destravar"):
        raise HTTPException(404, "Operacao desconhecida.")
    _authenticate(request, payload)
    if payload.get("escopo") != SCOPE:
        raise HTTPException(409, "Escopo M14/V31 invalido. Atualize a pagina.")
    data = _execute(operacao, payload.get('trava_id'))
    return JSONResponse(data, headers={"Cache-Control": "no-store"})
))
        FROM cniveis_modulos WHERE {FILTER}
    """)
    total, allowed, invalid = cur.fetchone()
    return int(total), int(allowed), int(invalid)

def _status(cur):
    active = _existing(cur)
    scope = active[6] if active else SCOPE
    total, allowed, invalid = _counts(cur, scope)
    drift = bool(active and _snapshot(cur, scope) != active[4])
    return {
        "escopo": SCOPE,
        "escopo_ativo": active[6] if active else None,
        "trava_id": int(active[0]) if active else None,
        "travado": active is not None,
        "travado_em": active[1].isoformat() if active else None,
        "registros_originais": int(active[2]) if active else total,
        "registros_removidos": int(active[3]) if active else total - allowed,
        "registros_atuais": total,
        "acoes_fora": total - allowed,
        "formato_invalido": invalid > 0,
        "divergencia": drift,
    }

def _create_state(cur):
    cur.execute(f"""
        CREATE TABLE IF NOT EXISTS {STATE} (
            id bigserial PRIMARY KEY,
            travado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
            destravado_em timestamptz,
            original jsonb NOT NULL,
            esperado jsonb NOT NULL,
            removidas jsonb NOT NULL
        )
    """)
    cur.execute(f"ALTER TABLE {STATE} ADD COLUMN IF NOT EXISTS escopo text NOT NULL DEFAULT 'geral'")
    cur.execute(f"REVOKE ALL ON TABLE {STATE} FROM PUBLIC")
    cur.execute(f"""
        CREATE UNIQUE INDEX IF NOT EXISTS rf_columbia_m14_uma_trava
        ON {STATE} ((1)) WHERE destravado_em IS NULL
    """)

def _check_write_safety(cur):
    # Nao permitir efeitos em cascata em outras tabelas sem revisar o schema CPS.
    cur.execute("""
        SELECT conname FROM pg_constraint
        WHERE contype = 'f' AND confrelid = 'cniveis_modulos'::regclass
          AND confdeltype IN ('c','n','d')
    """)
    if cur.fetchall():
        raise HTTPException(409, "Existem chaves estrangeiras com efeito em cascata. Revise a estrutura antes de alterar M14.")
    cur.execute("""
        SELECT tgname FROM pg_trigger
        WHERE tgrelid = 'cniveis_modulos'::regclass AND NOT tgisinternal
          AND tgenabled <> 'D' AND (tgtype::int & 12) <> 0
    """)
    if cur.fetchall():
        raise HTTPException(409, "Existem triggers de INSERT/DELETE em CNIVEIS_MODULOS. Revise a estrutura antes de alterar M14.")

def _lock(cur):
    FILTER = FILTERS[SCOPE]
    _check_write_safety(cur)
    if _existing(cur):
        raise HTTPException(409, "M14 ja esta travado. Atualize a tela.")
    total, allowed, invalid = _counts(cur)
    if not total:
        raise HTTPException(409, "Nenhum registro M14 encontrado.")
    if invalid:
        raise HTTPException(409, "Formato de ACAO inesperado. Nenhuma alteracao executada.")
    _create_state(cur)
    cur.execute(f"""
        INSERT INTO {STATE} (escopo, original, esperado, removidas)
        SELECT %s, COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)), '[]'::jsonb),
               COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t))
                        FILTER (WHERE {ALLOWED}), '[]'::jsonb),
               COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t))
                        FILTER (WHERE NOT ({ALLOWED})), '[]'::jsonb)
        FROM cniveis_modulos t WHERE {FILTER}
    """, (SCOPE,))
    active = _existing(cur)
    cur.execute(f"DELETE FROM cniveis_modulos WHERE {FILTER} AND NOT ({ALLOWED})")
    if cur.rowcount != total - allowed or _snapshot(cur) != active[4]:
        raise HTTPException(409, "Validacao da trava falhou. Operacao revertida.")
    LOG.info("M14/V31: trava id=%s, registros removidos=%s", active[0], active[3])

def _unlock(cur, expected_id):
    _check_write_safety(cur)
    active = _existing(cur)
    if not active:
        raise HTTPException(409, "Nao existe trava ativa.")
    if type(expected_id) is not int or expected_id != active[0]:
        raise HTTPException(409, "A trava mudou desde a consulta. Atualize a tela.")
    scope = active[6]
    # Confere tambem o escopo de cada linha do backup antes de inserir.
    cur.execute(f"""
        SELECT EXISTS (
          SELECT 1 FROM {STATE} s CROSS JOIN LATERAL jsonb_array_elements(s.removidas) x(rowdata)
          WHERE s.id = %s AND (x.rowdata->>'cod_modulo' IS DISTINCT FROM 'M14'
               OR (%s = 'usuario_71' AND btrim(x.rowdata->>'cod_usuario') IS DISTINCT FROM '71'))
        )
    """, (active[0], scope))
    if cur.fetchone()[0]:
        raise HTTPException(409, "Backup possui registros fora do escopo original. Restauracao recusada.")
    if _snapshot(cur, scope) != active[4]:
        raise HTTPException(409, "M14 foi alterado fora da ferramenta. Backup preservado; restauracao bloqueada para nao sobrescrever alteracoes.")
    # Colunas reais da tabela, incluindo identidade; colunas geradas sao recalculadas.
    cur.execute("""
        SELECT attname FROM pg_attribute
        WHERE attrelid = 'cniveis_modulos'::regclass AND attnum > 0
          AND NOT attisdropped AND attgenerated = ''
        ORDER BY attnum
    """)
    cols = ", ".join('"' + r[0].replace('"', '""') + '"' for r in cur.fetchall())
    if not cols:
        raise HTTPException(409, "Estrutura da tabela nao reconhecida.")
    cur.execute(f"""
        INSERT INTO cniveis_modulos ({cols}) OVERRIDING SYSTEM VALUE
        SELECT {cols}
        FROM jsonb_populate_recordset(NULL::cniveis_modulos,
             (SELECT removidas FROM {STATE} WHERE id = %s AND escopo = %s))
    """, (active[0], scope))
    if cur.rowcount != active[3] or _snapshot(cur, scope) != active[5]:
        raise HTTPException(409, "Restauracao nao corresponde ao backup. Operacao revertida.")
    cur.execute(f"UPDATE {STATE} SET destravado_em = clock_timestamp() WHERE id = %s", (active[0],))
    LOG.info("M14/V31: restaurado id=%s, registros=%s", active[0], active[3])

def _execute(operation, expected_id=None):
    conn = None
    try:
        conn = get_conn()
        conn.autocommit = False
        with conn.cursor() as cur:
            cur.execute("SELECT current_setting('server_version_num')::int")
            if cur.fetchone()[0] < 120000:
                raise HTTPException(409, "PostgreSQL 12 ou superior necessario para restauracao segura.")
            cur.execute("SET LOCAL lock_timeout = '5s'")
            cur.execute("SET LOCAL statement_timeout = '30s'")
            # A mesma trava serializa operacoes entre processos e impede escrita
            # concorrente na tabela ate o commit. Nao ha trava durante o recesso.
            cur.execute("LOCK TABLE cniveis_modulos IN SHARE ROW EXCLUSIVE MODE")
            if operation == "travar":
                _lock(cur)
            elif operation == "destravar":
                _unlock(cur, expected_id)
            result = _status(cur)
        if operation == "status":
            conn.rollback()
        else:
            conn.commit()
        return result
    except HTTPException:
        if conn is not None:
            conn.rollback()
        raise
    except Exception:
        if conn is not None:
            conn.rollback()
        LOG.exception("Falha na operacao M14: %s", operation)
        raise HTTPException(503, "Operacao nao concluida. Nenhuma alteracao parcial foi gravada. Verifique o log da API.")
    finally:
        if conn is not None:
            conn.close()

@router.post("/trava-m14-v31/{operacao}")
@router.post("/producao/trava-m14-v31/{operacao}")
def trava_m14(operacao: str, request: Request, payload: dict = Body(...)):
    if operacao not in ("status", "travar", "destravar"):
        raise HTTPException(404, "Operacao desconhecida.")
    _authenticate(request, payload)
    if payload.get("escopo") != SCOPE:
        raise HTTPException(409, "Escopo geral invalido. Atualize a pagina.")
    data = _execute(operacao, payload.get('trava_id'))
    return JSONResponse(data, headers={"Cache-Control": "no-store"})
