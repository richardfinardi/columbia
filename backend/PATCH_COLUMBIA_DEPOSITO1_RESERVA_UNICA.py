"""Instalacao local do inventario Columbia: unica trava de estoque e reserva fisica.

Mantem autenticacao, idempotencia, transacao, locks, Kardex e escopo do deposito 1.
Faz backup e checa sintaxe antes de substituir o modulo. Nao reinicia a API.
"""
from pathlib import Path
import os
import py_compile
import shutil
import sys
from datetime import datetime

ALVO = Path(sys.argv[1] if len(sys.argv) > 1 else r'C:\api-dados\inventario_columbia.py')
if not ALVO.is_file():
    sys.exit(f'ERRO: modulo nao encontrado: {ALVO}')
original = ALVO.read_text(encoding='utf-8-sig')
if '# UNICA TRAVA DE NEGOCIO DO INVENTARIO DO DEPOSITO 1:' in original:
    print('JA CORRIGIDO: nenhuma alteracao necessaria')
    sys.exit(0)
if ('def _executar_inventario(' not in original or
        'p.metodo_reposicao IN (0,1)' not in original or
        'WHERE cod_empresa=%s AND cod_produto=%s AND cod_deposito=%s' not in original):
    sys.exit('ERRO: versao do modulo diferente da homologada; nenhuma alteracao aplicada')

inicio = '            sem_deposito = not p["possui_cadastro_deposito"]\n'
fim = '            resumo.append(linha)\n'
if original.count(inicio) != 1 or original.count(fim) != 1:
    sys.exit('ERRO: formato do modulo inesperado; nenhuma alteracao aplicada')
a = original.index(inicio)
b = original.index(fim, a) + len(fim)
bloco = '''            sem_deposito = not p["possui_cadastro_deposito"]
            # UNICA TRAVA DE NEGOCIO DO INVENTARIO DO DEPOSITO 1:
            # quantidade contada nao pode ser inferior a reserva fisica do deposito 1.
            # Demais divergencias viram avisos, nao bloqueios do inventario.
            atual, novo = _num(p["qtde_total"]), item.qtde_inventariada
            reservado = _num(p["qtde_reservada"])
            solicitado_res = _num(p["qtde_solicitada_reservada"])
            avisos = []
            if novo + TOL < reservado:
                _falha(f"Produto {cod}: quantidade contada ({novo}) menor que QTDE_RESERVADA do deposito 1 ({reservado})")
            if not hmac.compare_digest(p["versao"], item.versao.lower()):
                avisos.append("Versao desatualizada; utilizado saldo atual do CPS")
            if not _igual(atual, item.estoque_esperado):
                avisos.append("Saldo anterior diverge do esperado; utilizado saldo atual do CPS")
            if not _igual(p["qtde_disponivel"], atual - reservado):
                avisos.append("Saldo disponivel anterior divergente; recalculado")
            if sem_deposito and (antigos or reservas or nfs):
                avisos.append("Deposito sem cadastro com registros vinculados")

            eh_lote = len(antigos) > 0 or p["tipo_controle"] in tipos
            processar_lotes = eh_lote and item.lotes is not None
            if eh_lote and not _igual(sum(_num(l["qtde"]) for l in antigos), atual):
                avisos.append("Soma dos lotes anteriores divergente; nao bloqueia")
            if eh_lote and item.lotes is None:
                avisos.append("Lotes nao informados; detalhes preservados")
            if not eh_lote and item.lotes is not None:
                avisos.append("Produto sem controle de lotes; detalhe informado ignorado")
            novos = {}
            if processar_lotes:
                for lote in item.lotes:
                    chave = _chave_lote({"nome": lote.nome, "guid_linha_nf_entrada": lote.guid_linha_nf_entrada})
                    if chave in novos:
                        avisos.append("Lotes duplicados no envio; detalhes preservados")
                        processar_lotes = False
                        break
                    novos[chave] = lote
                if processar_lotes and not _igual(sum(l.qtde for l in novos.values()), novo):
                    avisos.append("Soma de lotes difere do contado; detalhes preservados")
                    processar_lotes = False
            existentes = {}
            for l in antigos:
                chave = _chave_lote(l)
                if chave in existentes:
                    avisos.append("Lotes duplicados no CPS; detalhes preservados")
                    processar_lotes = False
                existentes[chave] = l
            if not processar_lotes:
                novos = {}
            houve_alteracao_lotes = processar_lotes and (any(
                not _igual(old["qtde"], novos[k].qtde if k in novos else 0)
                for k, old in existentes.items()) or any(
                k not in existentes and l.qtde > TOL for k, l in novos.items()))
            mudou = not _igual(atual, novo) or houve_alteracao_lotes
            if mudou and any(_num(n["qtde"]) > TOL for n in nfs):
                avisos.append("Saldo por NF existente; nao bloqueia")
            if houve_alteracao_lotes and reservado > TOL:
                avisos.append("Lotes alterados com reserva; conferir alocacao por lote")

            # Nao consulta nem reconcilia outros depositos.
            estoque_geral_cadastrado = p["estoque_produto"] is not None
            linha = {"cod_produto": cod, "codigo_interno": p["codigo_interno"],
                     "saldo_anterior": atual, "saldo_inventariado": novo,
                     "diferenca": novo - atual, "lotes_anteriores": len(antigos),
                     "lotes_inventariados": len(novos) if processar_lotes else len(antigos),
                     "alterado": bool(mudou), "avisos": avisos}
            resumo.append(linha)
'''
novo = original[:a] + bloco + original[b:]
# Se os detalhes de lotes nao vieram, nao zerar os lotes existentes.
ancora = '''            # So muda tabelas que foram identificadas e validadas nesta integracao.
            if eh_lote:
'''
if novo.count(ancora) != 1:
    sys.exit('ERRO: trecho de gravacao de lotes nao reconhecido; nada alterado')
novo = novo.replace(ancora, '''            # Grava detalhe apenas com contagem completa de lotes coerente.
            if processar_lotes and houve_alteracao_lotes:
''')
ancora = '''            if eh_lote:
                ids_cardex = []
'''
if novo.count(ancora) != 1:
    sys.exit('ERRO: trecho de Kardex nao reconhecido; nada alterado')
novo = novo.replace(ancora, '''            if processar_lotes and houve_alteracao_lotes:
                ids_cardex = []
''')
ancora = '(soma_depositos + novo - atual, req.cod_empresa, cod)'
if novo.count(ancora) != 1:
    sys.exit('ERRO: atualizacao do mestre nao reconhecida; nada alterado')
novo = novo.replace(ancora, '(_num(p["estoque_produto"]) + novo - atual, req.cod_empresa, cod)')

# Garantir que o trecho de aplicacao tem somente a trava de quantidade contada
# abaixo da reserva. A camada de autorizacao, idempotencia e erros do banco
# continua ativa fora dessa validacao de negocio.
regra = novo[novo.index('            sem_deposito = not p["possui_cadastro_deposito"]'):novo.index('            resumo.append(linha)')]
if regra.count('_falha(') != 1 or 'novo + TOL < reservado' not in regra:
    sys.exit('ERRO: verificacao de travas falhou; nada alterado')

# Escreve em staging no mesmo diretorio, compila, guarda backup e substitui.
staging = ALVO.with_name(ALVO.stem + '.staging_' + str(os.getpid()) + '.py')
backup = ALVO.with_name(ALVO.name + '.backup_' + datetime.now().strftime('%Y%m%d_%H%M%S'))
try:
    staging.write_text(novo, encoding='utf-8')
    py_compile.compile(str(staging), doraise=True)
    shutil.copy2(ALVO, backup)
    os.replace(staging, ALVO)
    print('CORRECAO INSTALADA:', ALVO)
    print('BACKUP:', backup)
    print('REGRA: quantidade contada >= QTDE_RESERVADA do deposito 1')
    print('Reinicie a API da Columbia para ativar; nao foi reiniciada automaticamente.')
finally:
    if staging.exists():
        staging.unlink()
