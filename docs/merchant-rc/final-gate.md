# Integration Final Gate 1.0 — Candidata Merchant 3.0

A rodada corretiva partiu do commit-base `4f2f8efa2025bc11b6b25272cfb1db6278090942` e da candidata auditada com 91 arquivos no manifesto. Os 12 arquivos de migration históricos e as seis migrations RC anteriores foram tratados como imutáveis. O Final Gate aplica mudanças de schema em migrations aditivas, ordenadas depois da RC.

## Resolução por frente

| Achados | Escopo | Evidência |
| --- | --- | --- |
| RC01–RC03 | Resolução pública de logística, origem das medidas, aprovação, diagnóstico e recálculo | [Logística e procedência](final-gate-logistics.md) |
| RC04, RC07 e RC08 | Atualidade por período, venda confirmada e cobertura do desempenho | [Qualidade de dados e score comercial](final-gate-data.md) |
| RC05 e RC06 | Estratégia programada e proteção do orçamento compartilhado | [Operações](final-gate-operations.md) |
| Regressão e compatibilidade | Testes locais, pós-migração, rollback, build e integridade dos artefatos | [QA da rodada](final-gate-qa.md) |

## Distribuição

- `opencode.json` é configuração local de IDE e está ignorado pelo Git.
- `next-env.d.ts` é gerado pelo Next.js e está ignorado pelo Git. O build o gera na pasta de trabalho isolada.
- `reports/SHA256SUMS-MERCHANT-3-BETA-FINAL-GATE-1-1.txt` é um arquivo histórico rastreado no commit-base. Ele faz parte do inventário completo e aparece no Full. O inventário das mudanças inclui apenas arquivos alterados, adicionados ou removidos.
- O Patch representa todas as mudanças sobre o commit-base. O manifesto inclui hashes das entradas Full, o delta sobre a candidata auditada e o inventário de exclusões intencionais. Os ZIPs foram lidos de volta para conferir CRC, tamanhos, conteúdo e entradas duplicadas.
- Os logs preservam os resultados TAP e as saídas dos comandos. Caminhos pessoais e autenticação sintética são redigidos. O ZIP de evidências e os logs separados ficam fora dos pacotes de código-fonte.

## Ativação

A candidata é destinada à nova auditoria independente. A Stable operacional depende da [matriz de riscos residuais](final-gate-risks.md) e da execução do [runbook de implantação e recuperação](runbooks.md) em ambiente autorizado.
