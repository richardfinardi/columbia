# Trava temporária M14 + V31 — Columbia

Portal: https://consultoriarf.net/columbia/travar/

Execute novamente o mesmo `INSTALAR_TRAVA_M14.bat` na máquina da API Columbia (C:\api-dados). O instalador atualiza o router existente, preserva a senha de 20 caracteres, faz backup do código e valida sintaxe/importação. Reinicie o start.bat habitual.

A instalação não modifica permissões. A operação TRAVAR TODOS é manual e aplica ambas as regras na mesma transação.

## Escopo

- PostgreSQL 12+. Todas as empresas.
- M14: mantém somente ações 10, 20 e 30 que já existiam, para todos os usuários (inclusive 98).
- V31: remove todas as ações de todos os usuários diferentes de 98. A V31 do usuário 98 fica fora do escopo de backup, exclusão e restauração; não são concedidos novos acessos.
- Nenhum outro módulo, CSENHA ou CSENMODU é alterado.
- Rota exclusiva /producao/trava-m14-v31; a página recusa respostas da versão anterior.
- Se houver trava antiga ativa (piloto 71 ou M14 geral), a interface permite apenas restaurá-la antes da nova trava conjunta. Não mistura backups.
- Backup integral do escopo afetado em public.rf_columbia_trava_m14, identificado por escopo m14_v31_exc98. DESTRAVAR TODOS reinsere os registros removidos e verifica igualdade integral com o backup.
- Operações transacionais: falhas implicam rollback conjunto. Se as alterações externas forem **apenas inclusões** e os registros esperados da trava estiverem intactos, o portal permite destravar com confirmação adicional `PRESERVAR ALTERACOES`. Nessa operação, a API restaura os registros removidos ainda ausentes do backup e mantém as inclusões externas. Se algum registro esperado tiver sido removido ou alterado externamente, a restauração automática continua bloqueada. Todas as comparações consideram multiplicidade de linhas (`EXCEPT ALL`) e ocorrem novamente dentro da transação. O backup original permanece preservado.
- Não há trigger instalado no ERP. Se houver triggers de INSERT/DELETE ou referências com cascata existentes, a operação é recusada para revisão.
- O CPS pode exigir novo login para recarregar permissões. Confirmar no CPS que V31 ficou indisponível aos demais usuários e que o 98 manteve suas permissões.

## Usuários conectados

A página consulta CSENHA com COALESCE(QTDE_INSTANCIA, 0) > 0, inclusive contas inativas se houver contador positivo. Mostra empresa, código, login, nome, cargo, quantidade de instâncias registradas e último login. A consulta autenticada POST /producao/trava-m14-v31/conectados é somente leitura, sem travar CNIVEIS_MODULOS, e atualiza a cada 30 segundos. O contador do CPS pode não refletir encerramentos inesperados; não é um teste de conexão TCP. Não desconecta ninguém.

TRAVAR exige contador zero, na tela e no backend. DESTRAVAR permite restaurar o backup conjunto ativo (inclusive criado manualmente no banco) mesmo com usuários conectados, mediante confirmação expressa DESTRAVAR TODOS; para o backup geral antigo M14, RESTAURAR M14. O piloto continua exigindo contador zero. A API confere o ID, escopo, conteúdo integral do backup e estado atual; divergências impedem a restauração. Se a consulta falhar, não há operação. O backend bloqueia temporariamente escritas em CSENHA durante a transação. Não desconecta usuários nem zera contadores. As permissões podem exigir novo login para surtir efeito. O botão de travar nunca admite exceção. A página exige versão 3 para executar alterações; a rota GET /producao/trava-m14-v31/versao retorna somente versão e escopo, para confirmar que a instância em execução foi atualizada.

## Conferência somente leitura

```sql
SELECT cod_empresa, cod_usuario, cod_modulo, acao, COUNT(*) AS quantidade
FROM cniveis_modulos
WHERE cod_modulo IN ('M14', 'V31')
GROUP BY cod_empresa, cod_usuario, cod_modulo, acao
ORDER BY cod_empresa, cod_usuario, cod_modulo, acao;
```

Após travar, esta consulta deve retornar zero linhas:

```sql
SELECT *
FROM cniveis_modulos
WHERE (cod_modulo = 'M14' AND acao NOT IN (10,20,30))
   OR (cod_modulo = 'V31' AND cod_usuario <> 98);
```

Não execute comandos manuais de DELETE/INSERT enquanto a ferramenta estiver em uso.
