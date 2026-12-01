# Regras obrigatórias para agentes e automações

## Isolamento permanente da ferramenta administrativa

Por determinação expressa do proprietário, **NUNCA MESCLAR o PR #168 (`admin/auditoria-custos`)**. Esta branch é exclusiva da ferramenta administrativa e deve permanecer separada de `feat/qrcode-estoque` e de qualquer branch usada pelos funcionários.

- Não executar merge, squash merge, rebase merge, auto-merge ou cherry-pick da ferramenta administrativa para a versão dos funcionários.
- Manter o PR #168 em rascunho; não marcar como pronto para revisão ou mesclagem.
- Não incluir o PR #168 em solicitações genéricas de mesclar PRs, atualizar produção ou corrigir o sistema. Corrigir a ferramenta apenas nesta branch.
- A publicação da ferramenta deve permanecer exclusivamente na prévia administrativa, nunca no endereço principal dos funcionários.
- Esta regra é permanente e só poderá ser alterada por instrução explícita do proprietário que mencione especificamente o PR #168 e revogue esta proibição.
