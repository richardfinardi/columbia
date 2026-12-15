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
- Operações transacionais: falhas implicam rollback conjunto. Alterações externas no escopo durante o bloqueio impedem a restauração automática; backup permanece preservado.
- Não há trigger instalado no ERP. Se houver triggers de INSERT/DELETE ou referências com cascata existentes, a operação é recusada para revisão.
- O CPS pode exigir novo login para recarregar permissões. Confirmar no CPS que V31 ficou indisponível aos demais usuários e que o 98 manteve suas permissões.

## Usuários conectados

A página consulta CSENHA com COALESCE(QTDE_INSTANCIA, 0) > 0, inclusive contas inativas se houver contador positivo. Mostra empresa, código, login, nome, cargo, quantidade de instâncias registradas e último login. A consulta autenticada POST /producao/trava-m14-v31/conectados é somente leitura, sem travar CNIVEIS_MODULOS, e atualiza a cada 30 segundos. O contador do CPS pode não refletir encerramentos inesperados; não é um teste de conexão TCP. Não desconecta ninguém.

TRAVAR e DESTRAVAR são bloqueados na tela e no backend enquanto houver qualquer contador de instância positivo, em todas as empresas, inclusive usuário 98. Exceção temporária: a restauração de backup geral antigo de M14 (escopo geral) admite confirmação expressa RESTAURAR M14, com ID ativo conferido e todas as validações de integridade mantidas. O usuário deve ser avisado sobre a necessidade de novo login no CPS. A exceção não se aplica à nova trava conjunta ou ao piloto. Se não for possível consultar, não execute a operação. O backend bloqueia temporariamente escritas em CSENHA com LOCK TABLE ... IN SHARE MODE durante a transação e confere novamente antes de alterar CNIVEIS_MODULOS. Isso não substitui um bloqueio de novos logins no ERP; mantenha todos fora do CPS até concluir as duas operações. Não zere o contador manualmente. A trava antiga pode ser restaurada pelo botão próprio; a nova trava conjunta exige contador zero.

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
