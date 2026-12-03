# Final Gate de dados e inteligência comercial

## RC04 · Consolidação por dia e período

Cada consulta lê, no mesmo snapshot do PostgreSQL, as linhas filtradas, os dias publicados e a última tentativa que cruza a janela solicitada. A tabela e o CSV distinguem a data da métrica, a data da coleta e o estado da consolidação. Dias publicados sem linhas observadas continuam derivados da cobertura de coleta, sem transformar ausência em zero. Uma falha ou publicação fora da janela não muda seus indicadores.

A maturidade é uma política local contada a partir do fim do dia da fonte. O Search Console tem três dias após o fechamento em horário do Pacífico. O GA4 tem dois dias no fuso declarado pela propriedade. Merchant Reports tem três dias para desempenho e sete para conversões orgânicas. Quando o fuso da propriedade está indisponível, a política usa a última virada civil, UTC−12. Esses prazos são margens operacionais para reduzir reprocessamento prematuro. [Search Console — datas e prazo de processamento](https://support.google.com/webmasters/answer/17010575) · [GA4 — atualidade](https://support.google.com/analytics/answer/11198161) · [Merchant API — dimensões dos relatórios](https://developers.google.com/merchant/api/reference/rest/reports_v1/accounts.reports)

Um dia coletado após sua maturidade continua consolidado em consultas históricas. Um dia coletado cedo demais fica provisório até amadurecer e depois fica pendente de reprocessamento até uma nova publicação. O relatório provisório do Search Console continua identificado separadamente. A interface mostra a última tentativa parcial sem apagar os dados consolidados já publicados. Totais comparativos, funil e análise SEO exigem toda a janela consolidada e todas as linhas da amostra. O scoring inclui apenas registros cujos próprios dias foram coletados depois da maturidade e exige o mínimo de cobertura por fonte. Uma coleta recente em outro período não libera dados prematuros.

## RC07 · Definição de venda confirmada

A view de serviço `merchant_rc_confirmed_sales` reúne pedido em estado pago e evento na outbox sem cancelamento. Receita, conversões por produto e seleção da outbox usam a mesma definição. A compra mantém a data de confirmação e usa janelas civis em America/Sao_Paulo. Uma alteração direta em `pedidos.status_pagamento` atualiza a revisão de evidências e bloqueia a validação e a autorização de envio de um pedido que perdeu a condição de pago. A validação trava o pedido antes da outbox, na ordem usada também nas decisões administrativas. A alteração de estado após um envio já autorizado pode exigir reconciliação externa. O resultado anterior de transporte permanece auditável.

As escritas de status encontradas na aplicação são a criação do pedido pendente no checkout e as transições de confirmação e cancelamento no RPC administrativo. O teste SQL também exerce uma atualização direta pelo papel de serviço fora do RPC, inclusive em duas conexões. A reconciliação registra estados da outbox e não altera a definição comercial.

## RC08 · Pontuação e comparabilidade

A versão `merchant-comm-2.1` mantém os quatro pesos nominais da 2.0 e altera a elegibilidade para usar dias consolidados. Cada snapshot da versão nova mostra quais componentes entraram na fórmula, pesos nominais e efetivos, evidências e limitações. Um resultado com menos de 100% dos pesos nominais é exibido como provisório. Produtos novos ou sem a cobertura mínima continuam sem pontuação. Resultados da 2.0 exibem cobertura histórica indisponível.

O ranking ordena por pontuação somente dentro de grupos com mesma fórmula, período e composição. Grupos distintos são organizados por cobertura nominal. O painel geral agrega os resultados da janela mais recente com os quatro componentes. No histórico de um produto, a variação comercial exige mesma versão, mesmo conjunto de componentes e janelas equivalentes sem sobreposição. Comparações técnicas permanecem independentes. Perder um componente pode alterar o número renormalizado, mas não gera uma melhora comprovada.

## Schema, rollback e verificação

A migration incremental `20261215000000` preserva as assinaturas dos RPCs anteriores. Ela acrescenta uma view com `security_invoker` e leitura restrita ao papel de serviço, uma consulta atômica por período e um gatilho de revisão quando o pagamento muda. O rollback restaura as definições anteriores dos RPCs e remove os objetos novos em ordem de dependência. Não modifica migrations publicadas, dados de pedidos nem snapshots existentes.

Os casos unitários e PostgreSQL cobrem amostras consolidadas, janelas distintas e sobrepostas, dados provisórios, mudança direta de status, cancelamento e fencing do envio. Executar `node --test tests/merchant-rc-integration.test.mts` e, em um ambiente descartável sem rede, `node --test tests/merchant-rc-data-quality-pg.test.mts` com `MERCHANT_RC_PG_CONTAINER` apontando para o container de QA da candidata.
