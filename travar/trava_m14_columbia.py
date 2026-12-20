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
SESSION_GUARD_VERSION = 3
UNLOCK_CONFIRM = 'DESTRAVAR TODOS'
LEGACY_CONFIRM = 'RESTAURAR M14'
# Qualquer instancia positiva bloqueia novas travas, inclusive conta inativa.
CONNECTED_FILTER = "COALESCE(qtde_instancia, 0) > 0"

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
               count(*) FILTER (WHERE cod_modulo = 'M14' AND (acao IS NULL OR btrim(acao::text) !~ '^[0-9]+$'))
        FROM cniveis_modulos WHERE {FILTER}
    """)
    total, allowed, invalid = cur.fetchone()
    return int(total), int(allowed), int(invalid)

def _drift_counts(cur, baseline_json, scope):
    """Compara registros como multiconjunto, preservando duplicatas."""
    cur.execute(f"""
        WITH base AS (
            SELECT rowdata FROM jsonb_array_elements(%s::jsonb) AS x(rowdata)
        ), atual AS (
            SELECT to_jsonb(t) AS rowdata FROM cniveis_modulos t
            WHERE {FILTERS[scope]}
        ), faltando AS (
            SELECT rowdata FROM base EXCEPT ALL SELECT rowdata FROM atual
        ), adicionados AS (
            SELECT rowdata FROM atual EXCEPT ALL SELECT rowdata FROM base
        )
        SELECT (SELECT count(*) FROM faltando), (SELECT count(*) FROM adicionados)
    """, (baseline_json,))
    missing, added = cur.fetchone()
    return int(missing), int(added)


def _status(cur):
    active = _existing(cur)
    scope = active[6] if active else SCOPE
    total, allowed, invalid = _counts(cur, scope)
    missing, added = _drift_counts(cur, active[4], scope) if active else (0, 0)
    drift = bool(missing or added)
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
        "bloqueio_sessoes": SESSION_GUARD_VERSION,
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
        "divergencia_aditiva": bool(active and added and not missing),
        "registros_adicionados": added,
        "registros_faltantes": missing,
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

def _unlock(cur, expected_id, drift_confirmation=None):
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
    missing, added = _drift_counts(cur, active[4], scope)
    if missing:
        raise HTTPException(409, f"Existem {missing} permissao(oes) originais alteradas ou removidas fora da ferramenta. Restauracao automatica bloqueada para preservar essas mudancas.")
    if added and drift_confirmation != "PRESERVAR ALTERACOES":
        raise HTTPException(409, f"Existem {added} permissao(oes) adicionadas fora da ferramenta. Confirme PRESERVAR ALTERACOES no portal para restaurar sem sobrescreve-las.")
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
    # Restaura APENAS os registros ausentes do backup. Preserva quaisquer
    # registros adicionados fora da ferramenta, inclusive restauracoes manuais.
    # EXCEPT ALL preserva multiplicidade de registros sem supor PK/UNIQUE.
    cur.execute(f"""
        WITH a_restaurar AS (
            SELECT rowdata FROM jsonb_array_elements(
                (SELECT removidas FROM {STATE} s WHERE id = %s
                   AND COALESCE(to_jsonb(s)->>'escopo', 'geral') = %s)
            ) AS x(rowdata)
            EXCEPT ALL
            SELECT to_jsonb(t) FROM cniveis_modulos t WHERE {FILTERS[scope]}
        )
        INSERT INTO cniveis_modulos ({cols}) OVERRIDING SYSTEM VALUE
        SELECT {cols}
        FROM jsonb_populate_recordset(NULL::cniveis_modulos,
             COALESCE((SELECT jsonb_agg(rowdata) FROM a_restaurar), '[]'::jsonb))
    """, (active[0], scope))
    restored = cur.rowcount
    still_missing, final_extra = _drift_counts(cur, active[5], scope)
    if still_missing:
        raise HTTPException(409, "Restauracao deixou registros originais ausentes. Operacao revertida.")
    LOG.info("M14/V31: restaurados=%s, registros externos preservados=%s", restored, final_extra)
    cur.execute(f"UPDATE {STATE} SET destravado_em = clock_timestamp() WHERE id = %s", (active[0],))
    LOG.info("M14/V31: restaurado id=%s, registros=%s", active[0], active[3])

def _assert_no_connected(cur):
    cur.execute(f"""
        SELECT count(*), COALESCE(sum(qtde_instancia), 0)
        FROM csenha WHERE {CONNECTED_FILTER}
    """)
    users, instances = cur.fetchone()
    if users or instances:
        raise HTTPException(
            409,
            f"Operacao bloqueada: {users} usuario(s) por empresa e {instances} instancia(s) registradas no CPS. Encerre todas as instancias antes de travar ou destravar."
        )


def _execute(operation, expected_id=None, unlock_confirmation=None, drift_confirmation=None):
    conn = None
    try:
        conn = get_conn()
        conn.autocommit = False
        with conn.cursor() as cur:
            cur.execute("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
            cur.execute("SELECT current_setting('server_version_num')::int")
            if cur.fetchone()[0] < 120000:
                raise HTTPException(409, "PostgreSQL 12 ou superior necessario para restauracao segura.")
            cur.execute("SET LOCAL lock_timeout = '5s'")
            cur.execute("SET LOCAL statement_timeout = '30s'")
            if operation in ("travar", "destravar"):
                cur.execute("LOCK TABLE csenha IN SHARE MODE")
            # A mesma trava serializa operacoes entre processos e impede escrita
            # concorrente na tabela ate o commit. Nao ha trava durante o recesso.
            cur.execute("LOCK TABLE cniveis_modulos IN SHARE ROW EXCLUSIVE MODE")
            if operation == "travar":
                _assert_no_connected(cur)
            elif operation == "destravar":
                # Restaura apenas um backup ativo identificado; nao concede novos acessos.
                active = _existing(cur)
                if not active or type(expected_id) is not int or expected_id != active[0]:
                    raise HTTPException(409, "A trava mudou desde a consulta. Atualize a tela.")
                cur.execute(f"SELECT count(*) FROM csenha WHERE {CONNECTED_FILTER}")
                users = int(cur.fetchone()[0])
                if users:
                    required = UNLOCK_CONFIRM if active[6] == SCOPE else LEGACY_CONFIRM if active[6] == "geral" else None
                    if required is None or unlock_confirmation != required:
                        raise HTTPException(409, "Ha usuarios conectados. A restauracao exige confirmacao expressa no portal.")
                    LOG.warning("Restauracao confirmada com usuarios conectados: id=%s; escopo=%s; usuarios=%s", expected_id, active[6], users)
            if operation == "travar":
                _lock(cur)
            elif operation == "destravar":
                _unlock(cur, expected_id, drift_confirmation)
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

def _connected_users():
    """Consulta somente leitura. QTDE_INSTANCIA indica instancias registradas pelo CPS."""
    conn = None
    try:
        conn = get_conn()
        conn.autocommit = False
        with conn.cursor() as cur:
            cur.execute("SET TRANSACTION READ ONLY")
            cur.execute("SET LOCAL statement_timeout = '10s'")
            cur.execute(f"""
                SELECT cod_empresa, codigo, nome, nome_completo, cargo,
                       qtde_instancia, dt_ult_login
                FROM csenha
                WHERE {CONNECTED_FILTER}
                ORDER BY nome, cod_empresa, codigo
            """)
            users = [
                {"empresa": r[0], "codigo": r[1],
                 "usuario": str(r[2] or "").strip(),
                 "nome": str(r[3] or "").strip(),
                 "cargo": str(r[4] or "").strip(),
                 "sessoes": int(r[5]),
                 "desde": r[6].isoformat() if r[6] else None}
                for r in cur.fetchall()
            ]
            cur.execute("SELECT clock_timestamp()")
            checked_at = cur.fetchone()[0].isoformat()
        conn.rollback()
        return {"usuarios": users, "total_usuarios_empresa": len(users),
                "total_sessoes": sum(u["sessoes"] for u in users),
                "consultado_em": checked_at, "fonte": "csenha.qtde_instancia",
                "bloqueio_sessoes": SESSION_GUARD_VERSION}
    except Exception:
        if conn is not None:
            conn.rollback()
        LOG.exception("Falha ao consultar instancias registradas no CPS")
        raise HTTPException(503, "Nao foi possivel consultar as instancias do CPS.")
    finally:
        if conn is not None:
            conn.close()


@router.get("/trava-m14-v31/versao")
@router.get("/producao/trava-m14-v31/versao")
def trava_versao():
    # Diagnostico de implantacao, sem acesso ao banco ou dados de usuarios.
    return JSONResponse({"versao": SESSION_GUARD_VERSION, "escopo": SCOPE},
                        headers={"Cache-Control": "no-store"})


@router.post("/trava-m14-v31/{operacao}")
@router.post("/producao/trava-m14-v31/{operacao}")
def trava_m14(operacao: str, request: Request, payload: dict = Body(...)):
    if operacao not in ("status", "travar", "destravar", "conectados"):
        raise HTTPException(404, "Operacao desconhecida.")
    _authenticate(request, payload)
    if payload.get("escopo") != SCOPE:
        raise HTTPException(409, "Escopo M14/V31 invalido. Atualize a pagina.")
    data = _connected_users() if operacao == 'conectados' else _execute(operacao, payload.get('trava_id'), payload.get('confirmacao_desbloqueio'), payload.get('confirmacao_divergencia'))
    return JSONResponse(data, headers={"Cache-Control": "no-store"})
