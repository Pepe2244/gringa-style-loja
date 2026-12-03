# GA4, funil e conversões confirmadas

O checkout continua registrando pedidos pendentes e abrindo o WhatsApp. O carrinho e o modal de compra rápida registram `generate_lead` após a criação do pedido e `whatsapp_click` antes do encaminhamento. `view_item`, `add_to_cart`, `begin_checkout`, `view_cart`, `remove_from_cart` e `shipping_quote` descrevem ações no funil. A aplicação emite um `page_view` por mudança de caminho consentida e envia o caminho sem a consulta da URL. Desative em Medição otimizada a emissão por alterações no histórico do navegador se a propriedade estiver configurada para gerar o mesmo `page_view`. [Referência de eventos GA4](https://developers.google.com/analytics/devguides/collection/ga4/reference/events)

## Confirmação comercial

1. Na tela Vendas e Conversões, localize o código registrado pelo checkout. Confirme o recebimento na fonte comercial antes de registrar a decisão.
2. Informe o valor recebido em reais e ateste a conferência. A confirmação compara esse valor com o total calculado e gravado pelo servidor. Divergências ficam pendentes de conciliação comercial.
3. O PostgreSQL trava o pedido, grava `pago`, cria uma única saída `purchase` com UUID estável e registra a decisão na mesma transação. Repetir a confirmação mantém o identificador e o registro de auditoria.
4. Um cancelamento remove o pedido dos agregados de receita comercial no momento da consulta. Se a transmissão já começou, o histórico de transporte e a reconciliação continuam disponíveis. A operação externa automatiza somente `purchase`. Uma eventual devolução registrada após o envio requer a conciliação manual correspondente no Google Analytics.

A API administrativa lista valores, códigos e estados com paginação. A receita é apurada em BRL por data de confirmação, no fuso America/Sao_Paulo. O histórico anterior ao processo RC pode conter compras emitidas pelo checkout para o GA4 ou conversões legadas de intenção. Use os pedidos confirmados como a fonte comercial da Merchant 3.0.

## Consentimento e dados de atribuição

Os eventos e a tag do navegador exigem aceite explícito. Quando o módulo de conversões está habilitado, a captura de `client_id` e `session_id` usa `gtag('get')` após esse aceite. Os UTMs aceitam rótulos de campanha limitados e ficam na atribuição interna. Somente o identificador pseudônimo da tag, a sessão quando aplicável, o identificador aleatório da transação e os campos de compra de catálogo entram no payload externo. O `value` exclui o frete e reflete os descontos aplicados aos itens com alocação exata em centavos. As preferências de cookies estão na página de privacidade. Revogar no mesmo navegador bloqueia a coleta e retira a atribuição dos pedidos associados ao cookie de revogação. Uma transmissão iniciada antes da revogação pode exigir reconciliação administrativa. [Consentimento da tag Google](https://developers.google.com/tag-platform/security/guides/consent), [API da tag Google](https://developers.google.com/tag-platform/gtagjs/reference)

O Measurement Protocol usa a data de confirmação, limitada a 72 horas no processador. O `session_id` só é incluído quando ainda cabe na janela de 24 horas recomendada para associar a atividade à sessão. Uma ausência de atribuição mantém a venda interna e a classifica como inelegível para transmissão. [Referência do Measurement Protocol](https://developers.google.com/analytics/devguides/collection/protocol/ga4/reference)

## Operação do outbox

| Estado | Significado |
| --- | --- |
| `pending` | Venda confirmada e aguardando processamento |
| `validated` | Payload validado localmente |
| `sent` | Fencing autorizou o início da transmissão |
| `accepted_transport` | O endpoint de coleta retornou 2xx |
| `observed` | O administrador observou a transação no relatório associado e registrou a evidência |
| `failure` | A validação de transporte pode ser repetida, com backoff, jitter e limite de cinco tentativas |
| `unknown` | A transmissão começou e seu resultado ficou ambíguo. Uma nova transmissão automática fica impedida |
| `dead_letter` | Falha terminal ou encerramento administrativo sem confirmação observada |
| `ineligible` | Identidade de analytics ausente ou sem consentimento vigente no registro |
| `cancelled` | A venda foi cancelada antes do despacho |

O serviço usa a validação estrita no endpoint `/debug/mp/collect` antes do envio ao `/mp/collect`. Uma resposta HTTP 2xx de coleta confirma o transporte. Depois de timeout, rate limit ou erro de servidor no endpoint de coleta, confira o UUID da transação no relatório GA4 antes de decidir a reconciliação. Mesmo UUIDs e leases não estabelecem entrega exatamente uma vez entre sistemas. O dry-run consulta a disponibilidade de trabalho sem executar transições ou fazer chamadas externas. [Validação de eventos](https://developers.google.com/analytics/devguides/collection/protocol/ga4/validating-events), [Referência de transporte](https://developers.google.com/analytics/devguides/collection/protocol/ga4/reference#transport)

## Ativação, capacidade e recuperação

- A tela depende de `MERCHANT_3_BETA_ENABLED` e `MERCHANT_3_RC_CONVERSIONS_ENABLED` com RC ou Stable habilitada. O envio exige `MERCHANT_3_STABLE_ENABLED=true` e `MERCHANT_3_RC_GA4_PURCHASE_SEND_ENABLED=true`. `MERCHANT_3_RC_KILL_SWITCH` desativa os caminhos da integração. Na Stable, `GA4_MEASUREMENT_ID` é o identificador do mesmo fluxo web do `NEXT_PUBLIC_GA_ID`. Configure `GA4_MEASUREMENT_PROTOCOL_API_SECRET` como secret do Worker e mantenha as flags de envio desligadas durante a configuração.
- Cada venda elegível consome uma linha de atribuição, uma linha de outbox com um snapshot reduzido de itens e uma a três linhas de auditoria comercial. Em um envio saudável, o processador usa duas chamadas ao Google e quatro RPCs. As retentativas automáticas abrangem somente a fase anterior ao início do envio.
- Antes de reverter a migration `20261210000000`, pare o processamento e guarde um backup verificado das três tabelas. O script em `supabase/rollbacks` remove a fila, os snapshots de conversão, a auditoria e a atribuição. Os estados comerciais de `pedidos` ficam preservados. Se precisar reativar, restaure primeiro os identificadores estáveis e os estados da fila a partir do backup para evitar reprocessamento de uma compra possivelmente transmitida.

## Estado e verificação

Confirmação e fila implementadas. Captura e cálculo foram verificados com dados sintéticos, o transporte com respostas simuladas e o contrato relacional em PostgreSQL isolado. A captura do fluxo web real, o processamento no Worker publicado e a observação de um pagamento legítimo no GA4 dependem de homologação autorizada. O conjunto `tests/merchant-3-rc-conversions-pg.test.mts` usa exclusivamente `gringa-merchant-rc-pg` e `merchant_rc_sales` quando `MERCHANT_RC_CONVERSION_PG=1` estiver configurado. O banco de teste precisa da tabela sintética de pedidos, dos papéis Supabase e da migration de conversão aplicada. Os testes `tests/merchant-3-rc-conversions.test.mts` e `tests/analytics-events.test.mts` executam sem o container.
