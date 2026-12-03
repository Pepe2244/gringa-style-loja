# Agente 9 — QA, segurança e release engineering

## Resultado da execução integral

A suíte final registrou **292 testes, 292 aprovados, 0 falhas, 0 cancelados e 0 ignorados**. O registro TAP está em `build/deliverables/qa/tests-all-verified.log`. O ambiente usou Node.js 24, PostgreSQL 17.12 para Beta e RC, PostgreSQL 16 para os testes da outbox e GoTrue/PostgREST em namespace Docker sem rede externa. A autorização de teste e os JWTs locais foram sintéticos.

| Verificação | Resultado |
| --- | --- |
| TypeScript | `npm run typecheck` aprovado |
| ESLint | `npm run lint` aprovado |
| Next.js e OpenNext | Compilação, prerender e geração do Worker aprovados |
| Migrations | Seis migrations RC aplicadas sobre baseline sanitizada, Alpha.4, Hotfix Storage com fixture e Beta |
| Rollback | Seis rollbacks aplicados em ordem inversa e seis migrations reaplicadas com sucesso |
| Auditoria de artefatos | Zero ocorrências do auditor nos bundles e nos ZIPs revisados |
| Regressão HTTP local | Home, loja, rifa, acompanhamento, GS Serviços Industriais, carrinho, admin, sitemap e feed retornaram 200 |
| Página de produto | Produto sintético retornou 200 e declarou Schema.org Product. Produto inexistente retornou 404. |
| Proteções de API | Requisição sem sessão 401, origem divergente 403, RC desativada com sessão e Cron desativado 503 |

## Cobertura real

Foram **27 testes com PostgreSQL real**, incluindo testes híbridos com provedores simulados.

- 8 testes Alpha de reconciliação, isolamento por conta, locks, escopos e recuperação de leases.
- 5 testes PostgreSQL da Beta sobre cotação/cache, atomicidade, concorrência, retenção e rollback para Alpha.
- 5 testes PostgreSQL Gate 1.1 sobre rejeição de recálculo antigo, evidência por país, preservação das decisões e retenção concorrente.
- 3 testes PostgreSQL de confirmação, outbox, concorrência, reconciliação e rollback de conversões.
- 5 testes PostgreSQL RC de RLS e ACL, publicação idempotente, retenção, alertas, scoring, revisão logística e fencing.
- 1 teste HTTP com GoTrue e PostgREST reais locais cobrindo roles, RLS, ACLs, RPCs e concorrência.

Os demais testes incluem operações puras, fixtures e verificações estáticas. Os coletores Google, Measurement Protocol, respostas SuperFrete/Correios, consentimento no navegador e aspectos do motor Beta usam mocks quando exercitam interfaces externas. Verificações estáticas incluem imutabilidade de migrations, flags, presença de guards, seleção de colunas e análise de artefatos. Os testes HTTP de regressão usaram respostas Supabase simuladas e um produto sintético isolado.

## Falhas iniciais e correções

- A regressão inicial sem Docker autorizado falhou nos casos de banco. A suíte foi reexecutada em containers descartáveis exclusivos.
- A primeira aplicação da fixture de Storage exigiu conceder criação no schema ao usuário local do PostgreSQL. A migration histórica permaneceu intacta.
- A primeira regressão com as migrations RC encontrou duas asserções históricas que fixavam a quantidade de rotas e migrations. Seus substitutos verificam a presença integral das rotas da Beta, a guarda de todas as novas rotas, a preservação das 12 migrations históricas e a presença de rollback para cada migration nova.
- O teste PostgREST inicialmente contou quatro rotinas da extensão `unaccent` explicitamente preservadas pela baseline. A asserção foi ajustada para excluir somente objetos pertencentes à extensão, mantendo o teste de EXECUTE de todas as funções da aplicação.
- O primeiro build isolado encontrou uma limitação de leitura do esbuild no sandbox. O build seguinte, com um link para dependências, falhou na resolução do Sharp nativo. O build aprovado reproduziu o ambiente com dependências copiadas para um diretório independente e bloqueio de rede no carregador de runtime de QA.
- Durante integração paralela, houve erros transitórios de TypeScript e regras React/ESLint. Os módulos e tipos foram reconciliados e os gates finais foram reexecutados.

## Limites da homologação

A conta Merchant real, as propriedades Google, uma compra real no Measurement Protocol, as cotações SuperFrete e o cache distribuído ao vivo exigem autorização e configuração externa. A capacidade sob carga e os limites de CPU no plano do Worker exigem teste no ambiente autorizado. A verificação visual completa em navegador e o teste real do checkout com pagamento também permanecem para homologação externa. A Stable operacional depende dessas etapas.

## Evidências locais

- `build/deliverables/qa/tests-all-verified.log`
- `build/deliverables/qa/pg-migrations-final.log` e `pg-rollback-final.log`
- `build/deliverables/qa/build-verified.log` e `smoke-verified.log`
- `build/deliverables/qa/audit-worker-final.log` e `audit-next-final.log`
- `build/deliverables/SHA256SUMS.txt`, `PATCH-MANIFEST.json` e `ARQUIVOS-MODIFICADOS.txt`
