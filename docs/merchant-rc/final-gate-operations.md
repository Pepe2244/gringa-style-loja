# Final Gate de operações

## RC05 — Adaptador de agendamento do Worker

O entrypoint `merchant-worker.mjs` preserva o `fetch` e as exportações nomeadas do Worker OpenNext e adiciona `scheduled`. O adaptador encaminha a solicitação autenticada a `POST /api/cron/merchant-rc` pela própria função `fetch` do OpenNext. O endereço sintético é usado apenas para montar o Request. O caminho HTTP anterior para um agendador autorizado permanece disponível. [Custom Worker no OpenNext](https://opennext.js.org/cloudflare/howtos/custom-worker)

A expressão esperada é `0 * * * *`. O repositório conserva o Wrangler sem `triggers.crons`. A configuração da agenda e o uso em runtime dependem de autorização futura. Para uma validação sem efeitos comerciais, habilite Stable, Beta, automação e cron no ambiente isolado, defina um segredo local sintético para `MERCHANT_3_RC_CRON_SECRET` e mantenha `MERCHANT_3_RC_CRON_DRY_RUN=true`. A flag exige o literal `false` para liberar execução agendada depois da homologação. A sincronização oficial também passa pelo controle Alpha. O envio de conversões exige a própria flag de envio. [Agendamento UTC e configuração de gatilhos](https://developers.cloudflare.com/workers/configuration/cron-triggers/)

| UTC | Operação |
| --- | --- |
| 08h | Sincronização oficial somente leitura |
| 13h e 14h | Search Console diário e páginas em janela de sete dias, até D-4 |
| 15h e 16h | Merchant Reports diário e produtos em janela de sete dias, até D-7 |
| 17h, 18h e 19h | GA4 diário, eventos e itens em janela de sete dias, até D-3 |
| 20h e 21h | Recálculo e alertas |
| Domingo, 22h | Retenção |
| Demais horas desocupadas | No máximo um item da outbox, se o envio estiver habilitado |

O app deriva o intervalo do evento UTC, reclama um slot de duração limitada no PostgreSQL e conclui a tentativa com o token da lease. Em caso de evento repetido, o estado concluído bloqueia novo processamento. Uma execução interrompida sem conclusão pode ter a lease retomada depois de 15 minutos se houver redespacho válido. Entradas de mais de duas horas são ignoradas pelo mecanismo. Falhas classificadas aparecem no resultado do Cron sem registrar o corpo dos provedores. Consulte o histórico de eventos e reprocesse lotes por janela quando houver motivo. A outbox e a sincronização preservam seus mecanismos próprios de idempotência.

Teste com fixtures em Wrangler local após gerar o Worker em ambiente sanitizado. Use o Local Explorer com expressão ad hoc ou o endpoint local `/cdn-cgi/local/scheduled` com `cron=0+*+*+*+*` e `time` em epoch ms alinhado a uma hora UTC disponível no período aceito. O teste comportamental também injeta o `fetch` do Worker e verifica que o despacho depende de flags, horário válido e Bearer sintético. Desligue o cron pela flag `MERCHANT_3_RC_CRON_ENABLED=false` ou pelo kill switch. Na futura configuração aprovada, retire o gatilho da configuração de hospedagem para interromper também sua frequência. [Teste local dos gatilhos](https://developers.cloudflare.com/workers/configuration/cron-triggers/#test-cron-triggers-locally)

O adaptador usa um gatilho por ambiente e até 24 eventos ao dia. A coleção reserva no máximo 35 tentativas Google por invocação e evita uma consulta PostgreSQL por requisição externa. O plano Workers Free admite até 50 subrequisições e 10 ms de CPU por invocação. O orçamento não mede CPU, tempo real, limites dos demais módulos ou cotas do provedor. A validação de capacidade do plano, do custo marginal e da estratégia do ambiente permanece necessária antes da ativação. [Limites do Workers](https://developers.cloudflare.com/workers/platform/limits/)

## RC06 — Orçamento de chamadas compartilhado

As coletas iniciadas pelo painel e pelo agendamento usam o mesmo RPC de reserva antes de obter token ou chamar um relatório. O PostgreSQL serializa a admissão em uma transação, verifica concorrência, fonte e propriedade e cria a lease de coleta no mesmo commit. As janelas abaixo são móveis.

| Âmbito | Simultâneas | Tentativas/minuto | Tentativas/hora | Tentativas/24h |
| --- | ---: | ---: | ---: | ---: |
| Global | 2 | 70 | 210 | 840 |
| Merchant Reports | Sujeito ao global | 70 | 105 | 350 |
| Search Console | Sujeito ao global | 35 | 70 | 210 |
| GA4 Data API | Sujeito ao global | 70 | 105 | 350 |
| Fonte e propriedade ou conta | 1 | 35 | 70 | 175 |

Cada tentativa de OAuth, relatório ou retry efetivamente iniciada consome uma unidade. O deadline local é de 60 segundos a partir da solicitação de admissão. O PostgreSQL mantém a lease por até 90 segundos para permitir a publicação e a liquidação. Quando o resultado chega com a lease válida, a reserva é substituída pelo consumo apurado, liberando unidades sobrantes. Quando a execução cai ou a confirmação não chega, a reserva inteira fica contabilizada nas janelas aplicáveis e a lease expira. O stream pode ser recuperado com fence mais novo. Janelas de retenção expiram os lançamentos do orçamento após dois dias.

O backoff existente para respostas transitórias e a indicação `retryAfterSeconds` evitam reenfileiramento automático imediato. Banco indisponível ou resposta de reserva inválida interrompem o caminho antes de OAuth. Redis é opcional para recursos que já o usavam e não compõe este controle. A sincronização oficial de Merchant e o Measurement Protocol mantêm suas políticas próprias. Os limites da tabela tratam Merchant Reports, Search Console e GA4 Data API.

A migration incremental `20261216000000_merchant_3_0_rc_operations_gate.sql` cria tabelas fechadas por RLS e RPCs acessíveis ao service role. Seus pares de rollback retiram orçamento e agenda depois da reversão da aplicação e da suspensão das flags. As funções históricas de métricas continuam disponíveis para compatibilidade de banco e chamadas internas da camada nova. O caminho de coleta do aplicativo usa a admissão compartilhada.

## Verificação

- Testes de comportamento injetam o handler Workers, transporte Google e repositório do slot. Conferem janela UTC, flags, autenticação, deduplicação, falhas, prazo e contagem de retentativas sem chamadas externas.
- Testes PostgreSQL conferem reserva e liquidação, limites por fonte e propriedade, RLS/ACL, recuperação de lease vencida, fencing e transações disputando a mesma propriedade.
- A auditoria final do coordenador consolida logs de build, testes, PostgREST e migrations. Cron, credenciais de provedor e configuração de capacidade continuam sujeitos à homologação externa.
