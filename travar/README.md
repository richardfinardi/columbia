# Trava temporária M14 — Columbia (piloto usuário 71)

Portal: https://consultoriarf.net/columbia/travar/

Execute `INSTALAR_TRAVA_M14.bat` na máquina onde roda a API Columbia (C:\api-dados). O instalador preserva o api.py e registra apenas o router novo, valida sintaxe/importação e gera uma senha aleatória de 20 caracteres exibida uma única vez. Guarde-a. Somente o salt e o hash PBKDF2 ficam no arquivo local trava_m14.secret.json. Reinicie o start.bat habitual.

A instalação não modifica permissões do CPS. O primeiro acesso consulta apenas a situação. A operação TRAVAR é manual.

## Escopo

- PostgreSQL 12+; CNIVEIS_MODULOS deve ter uma linha por ação, com ACAO escalar numérica. Não foi possível conferir o schema real neste repositório.
- Piloto fixo no servidor: somente COD_MODULO = 'M14' e COD_USUARIO = 71. Não há opção de travar todos nesta versão.
- Rota exclusiva /producao/trava-m14-teste-71; a página recusa respostas da API antiga. O backup registra o escopo usuario_71. Antes de liberar a versão geral, destrave o piloto e confirme a restauração.
- Preserva somente as ações 10, 20 e 30 já existentes. Não concede ações a quem não as tinha.
- Backup integral do M14 do usuário 71 em public.rf_columbia_trava_m14, inclusive linhas preservadas e removidas, com data da operação. A conta da API precisa poder criar esta tabela/índice e inserir/remover em CNIVEIS_MODULOS.
- TRAVAR remove somente as demais linhas. DESTRAVAR reinsere as linhas removidas e verifica a igualdade integral com o original. As operações são transacionais; falha implica rollback.
- Não há trigger instalado na tabela do ERP. Evite editar as permissões M14 por fora durante a trava; se houver divergência, o sistema bloqueia a restauração automática e mantém o backup.
- Se houver triggers de INSERT/DELETE ou referências com cascata, a operação é recusada para revisão técnica.
- O CPS pode exigir fechar/reabrir o programa para recarregar permissões. Validar com um usuário de teste antes do recesso.

## Conferência somente leitura

```sql
SELECT acao, COUNT(*) AS quantidade
FROM cniveis_modulos
WHERE cod_modulo = 'M14' AND cod_usuario = 71
GROUP BY acao
ORDER BY acao;
```

Não execute comandos manuais de DELETE/INSERT enquanto a ferramenta estiver em uso.
