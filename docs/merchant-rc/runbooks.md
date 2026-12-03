# Configuração, implantação, rollback e recuperação

## Integrações e permissões

| Integração | Identificador | Acesso necessário |
| --- | --- | --- |
| Merchant API v1 | `merchant_integrations.merchant_account_id` ou `GOOGLE_MERCHANT_ID` | Projeto com Merchant API, conta de serviço associada ao Merchant Center com leitura, acesso ao desempenho para Reports |
| Search Console API | `GOOGLE_SEARCH_CONSOLE_PROPERTY` | Permissão de leitura sobre a propriedade exata, `sc-domain:dominio` ou URL de prefixo com protocolo |
| GA4 Data API | `GA4_PROPERTY_ID` numérico | Conta de serviço com acesso de leitura à propriedade, Analytics Data API habilitada |
| GA4 Measurement Protocol | `GA4_MEASUREMENT_ID` da origem web | Segredo do fluxo em `GA4_MEASUREMENT_PROTOCOL_API_SECRET`, consentimento de analytics e atribuição capturada no pedido |
| PostgreSQL e Supabase | `NEXT_PUBLIC_SUPABASE_URL` | Acesso de aplicação server-side com `SUPABASE_SERVICE_ROLE_KEY` |
| SuperFrete | Política logística e CEP válidos | `SUPERFRETE_TOKEN` no runtime e medições físicas aprovadas |
| Correios | Contrato e serviços habilitados | Credenciais e cartão de postagem quando aplicável |
| Upstash | Instância REST | `UPSTASH_REDIS_REST_URL` e `UPSTASH_REDIS_REST_TOKEN` no runtime |
| Agendador | Endpoint `POST /api/cron/merchant-rc` | Bearer separado em `MERCHANT_3_RC_CRON_SECRET`, 32 a 256 caracteres |

### Conta de serviço e validação inicial

1. No Google Cloud, habilite Merchant API, Search Console API e Google Analytics Data API para as fontes autorizadas. Use uma conta de serviço dedicada à leitura. Disponibilize `GOOGLE_SERVICE_ACCOUNT_JSON` como segredo de runtime ou use `GOOGLE_SA_CLIENT_EMAIL` e `GOOGLE_SA_PRIVATE_KEY`. Mantenha o segredo fora do repositório e dos artefatos.
2. Conceda os acessos na conta Merchant, propriedade Search Console e propriedade GA4. Preencha os identificadores na configuração do ambiente de homologação.
3. No painel, consulte Configuração das Integrações. Faça o dry-run da primeira coleta e depois autorize uma janela curta por fonte. Confirme estado, datas, cobertura, armazenamento e métricas em comparação com a interface oficial.
4. Organize primeiro coleta diária, depois granularidades de análise. Um relatório com dados recentes provisórios mantém conjunto próprio.
5. Use uma propriedade GA4 de teste e somente compras legítimas para a checagem completa de produção. O endpoint de validação do Measurement Protocol valida o payload. A confirmação de ingestão exige observação separada no GA4.
6. Configure segredos do Worker pelo gerenciador de segredos. `wrangler.jsonc` conserva as variáveis existentes com `keep_vars`. Trate o público ID GA4 e a propriedade GA4 como identificadores diferentes.

[Merchant Reports v1](https://developers.google.com/merchant/api/guides/reports/get-started) · [Search Analytics](https://developers.google.com/webmaster-tools/v1/searchanalytics/query) · [Search Console e cobertura](https://developers.google.com/webmaster-tools/v1/how-tos/all-your-data) · [GA4 Data API](https://developers.google.com/analytics/devguides/reporting/data/v1) · [Measurement Protocol](https://developers.google.com/analytics/devguides/collection/protocol/ga4) · [Validação](https://developers.google.com/analytics/devguides/collection/protocol/ga4/validating-events)

### Checklist RC em homologação

- [ ] Compare SHA256 dos ZIPs, migrations e rollbacks. Confira commit-base, inventário de arquivos, origem dos dados e relatório de testes.
- [ ] Prepare banco e Worker exclusivos, com fixture sanitizada e sem variáveis de produção. Revise a lista de migrations com a ferramenta de implantação em dry-run.
- [ ] Aplique as migrations novas em ordem ascendente apenas no ambiente autorizado. A atualização da candidata RC começa em `20261214000000`, após as seis migrations RC e as 12 históricas já aplicadas. Confirme RLS, ACLs e o histórico completo. Use o snapshot de evidências em recálculo RC.
- [ ] Rode typecheck, lint, testes Node, SQL isolado e build OpenNext. Compare loja, checkout, feed, sitemap, Schema.org, rifa e painel.
- [ ] Habilite a RC e uma fonte por vez. Teste status configurada, sem acesso, parcial, atrás do prazo e válida.
- [ ] Revise a procedência de cada produto antes de registrar embalagem confirmada. Compare simulação, cotação manual e valores oficiais.
- [ ] Confirme um pedido legítimo no ambiente autorizado, verifique idempotência, cancelamento e reconciliação. Verifique ausência de PII.
- [ ] Execute retenção em dry-run e confira o volume previsto. Exercite o kill switch e o teste de restauração.

### Checklist Stable

- [ ] Todos os itens RC concluídos, com integrações ao vivo autorizadas e evidenciadas.
- [ ] Validar configuração, logs, orçamento, excesso de chamadas, limite de CPU, falhas repetidas, perda de cobertura e backup restaurado.
- [ ] Autorizar janela de implantação e preservar snapshot da versão Worker. Aplicar somente migrations verificadas. Conferir a matriz de flags.
- [ ] Habilitar `MERCHANT_3_STABLE_ENABLED` depois de validar a RC no ambiente real. Automatização, Cron, envio externo e logística pública exigem aprovações independentes.
- [ ] Verificar que XML continua fonte primária. Confirmar novamente o fluxo WhatsApp, as rotas públicas e a ausência de escrita na Merchant API.

### Operação programada

O adaptador do Worker usa a expressão `0 * * * *` e despacha uma operação por hora UTC. O gatilho permanece ausente do Wrangler e `MERCHANT_3_RC_CRON_DRY_RUN` assume simulação por padrão. A ativação exige validar capacidade, configurar o ambiente autorizado e confirmar as flags e os segredos. [Agenda, controles de concorrência, teste local e desligamento](final-gate-operations.md)

A rota HTTP autenticada aceita chamadas manuais de um agendador autorizado com `task`, `dryRun` e o Bearer. Para `task=collect`, inclua `source`, `dataset`, `startDate` e `endDate`. Passe `dryRun: false` somente para execução. Reprocesse uma janela recente após a chegada de dados consolidados e divida backfills respeitando o orçamento compartilhado.

### Rollback

1. Acione o kill switch. Verifique o bloqueio dos jobs, o estado das conversões em trânsito e o funcionamento do modo XML.
2. Reverta para a versão anterior do Worker se a falha estiver no aplicativo. Mantenha migrations compatíveis aplicadas até que o backup e a restauração sejam revisados.
3. Para desfazer somente o Integration Final Gate em um ambiente autorizado, exporte os dados novos, volte primeiro o aplicativo à candidata RC anterior e reverta `20261216000000`, `20261215000000` e `20261214000000`, nessa ordem. Se a decisão também incluir a RC, exporte os estados de recálculo e de outbox e prossiga com as seis reversões RC em ordem decrescente. Rollbacks removem estruturas ou registros internos e exigem backup antes da execução.
4. Reconciliem-se pagamentos, cancelamentos e resultados externos por transaction ID antes de reprocessar uma conversão ambígua. Um rollback local não revoga uma entrega externa.

### Backup e recuperação

1. Antes da implantação ou retenção confirmada, registre versão Worker, hashes e histórico Supabase. Exporte catálogo, histórico comercial, escopo Merchant, políticas, métricas, alertas, outbox e procedência para armazenamento controlado e com acesso restrito.
2. Restaure em um ambiente descartável. Valide contagem de linhas, FKs, RLS e ACLs. Confira maior fence, leases ativos, estado da outbox, job completo mais recente e retenção.
3. Reaplique a configuração com credenciais de homologação. Refaça diagnósticos e rejeição de respostas antigas. Repita o smoke test do checkout e das rotas públicas.
4. Preserve IDs de transação e trilha de decisões comerciais. Reative integrações individualmente após reconciliação.

[Política de backup existente](../infrastructure/backup-and-retention-policy.md) · [Recuperação de desastre](../infrastructure/disaster-recovery-runbook.md)
