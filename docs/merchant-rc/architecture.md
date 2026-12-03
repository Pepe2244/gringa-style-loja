# Merchant 3.0 RC e Stable

A RC é a integração local da operação. A Stable é o modo de ativação após homologação. O modo efetivo do Merchant Center é `xml_primary_api_readonly`. A conta registrada no baseline informado é 5856171433. Métricas, pedidos existentes e registros reais continuam nos ambientes de origem.

O [Integration Final Gate 1.0](final-gate.md) acrescenta as correções de integração, o adaptador agendado com dry-run, a cobertura por janela e o orçamento compartilhado. Os controles de ativação e recuperação atuais estão no [runbook](runbooks.md).

## Arquitetura

- O painel administrativo reutiliza a sessão, a proteção de origem e a infraestrutura da Beta. O navegador consulta rotas com `Cache-Control: no-store`. As credenciais dos provedores e o cliente Supabase administrativo ficam no servidor.
- O coletor publica por fonte, propriedade, conjunto, versão e data. PostgreSQL cria um lease com fence monotônico. O encerramento atualiza o checkpoint e publica o lote em uma transação. Lotes parciais e falhos preservam a última publicação elegível. Dias coletados com zero linhas representam cobertura da coleta. Valores numéricos zero exigem observação.
- A identidade usa recurso Merchant, oferta, idioma, feed label, mercado, loja e método de marketing. Uma associação ambígua permanece sem produto associado no ranking.
- A revisão de evidências protege o recálculo contra mudanças simultâneas no catálogo, políticas, resultados oficiais e conjuntos de métricas. Recomendações mantêm o histórico administrativo. Relatórios operacionais são redigidos.
- O pedido criado pelo checkout continua pendente até a confirmação comercial. A transação local registra o pagamento e cria uma única entrada de outbox. O envio exige consentimento atual, atribuição válida, conteúdo permitido e flags. O ID de transação é persistente e respostas ambíguas entram em reconciliação.
- A procedência logística guarda medidas por atributo e aprovação. A cotação oficial exige medidas elegíveis. As rotas geram simulações preliminares isoladamente. SuperFrete e cache em produção aguardam certificação.
- A operação agendada executa um lote por invocação. O PostgreSQL coordena persistência, retenção e auditoria. O projeto mantém o agendador e a fila externa sem configuração automática.

## Flags

Todas começam desligadas. As flags novas aceitam o literal `true`. Defina a flag de kill switch com `true` para bloquear a RC e a Stable. Remova seu valor para permitir a reativação planejada. As flags Beta e Alpha têm a semântica anterior.

| Variável | Ativação |
| --- | --- |
| `MERCHANT_3_ALPHA_ENABLED` | Sincronização oficial existente |
| `MERCHANT_3_BETA_ENABLED` | Painel e rotas existentes usados pela RC |
| `MERCHANT_3_BETA_SHIPPING_CACHE_ENABLED` | Cache Beta com o comportamento anterior |
| `MERCHANT_3_RC_ENABLED` | Integração local e supervisão administrativa |
| `MERCHANT_3_STABLE_ENABLED` | Stable após homologação e ativação autorizada |
| `MERCHANT_3_RC_KILL_SWITCH` | Bloqueio global RC e Stable para qualquer valor preenchido |
| `MERCHANT_3_RC_MERCHANT_REPORTS_ENABLED` | Coleta Merchant Reports |
| `MERCHANT_3_RC_SEARCH_CONSOLE_ENABLED` | Search Console e auditoria SEO |
| `MERCHANT_3_RC_GA4_DATA_ENABLED` | GA4 Data API |
| `MERCHANT_3_RC_CONVERSIONS_ENABLED` | Confirmação comercial e preparação da outbox |
| `MERCHANT_3_RC_GA4_PURCHASE_SEND_ENABLED` | Envio condicionado a Stable e conversões internas |
| `MERCHANT_3_RC_AUTOMATION_ENABLED` | Execução de operações no painel |
| `MERCHANT_3_RC_CRON_ENABLED` | Entrada programática condicionada a Stable, automação e segredo |
| `MERCHANT_3_RC_CANONICAL_LOGISTICS_ENABLED` | Procedência e cotação canônicas administrativas |
| `MERCHANT_3_RC_PUBLIC_LOGISTICS_ENABLED` | Permissão para resolução pública após Stable e homologação |
| `MERCHANT_3_RC_SHIPPING_CACHE_ENABLED` | Cache das cotações RC quando a logística canônica está ativa |

## Consumo estimado

- Cada coleta executa até 34 chamadas de relatório, mais autenticação, leitura da configuração, associação e duas chamadas de banco para lease e publicação. Divida backfills por janela e por relatório. Busca detalhada pode exigir janelas de até 28 dias ou menores. O limite de CPU do plano Free requer medição própria antes da ativação dos jobs. [Limites do Cloudflare Workers](https://developers.cloudflare.com/workers/platform/limits/)
- Como cenário de planejamento, 22 produtos × 1 mercado × 2 métodos × 400 dias representam 17.600 linhas para uma granularidade diária de produto. Uma faixa de 500 a 1.500 bytes por linha incluindo índices representa aproximadamente 8,8 a 26,4 MB. Dimensões amplas de SEO e GA4 podem superar o total de produto. Meça com `pg_total_relation_size` e com a contagem efetiva após um piloto.
- A retenção padrão é de 400 dias para métricas e 90 dias para jobs. Recomendações, conversões e atributos logísticos seguem seus próprios históricos. O uso real depende das granularidades, cobertura, frequência e tráfego. O operador deve revisar o plano antes de adicionar uma fila. [Limites do Cloudflare Queues](https://developers.cloudflare.com/queues/platform/limits/)

## Relatórios e runbooks

- [Configuração Google, implantação, rollback e recuperação](runbooks.md)
- [Persistência e segurança do banco](database.md)
- [Merchant Reports](merchant-reports.md)
- [Search Console e SEO](search-console.md)
- [Analytics e conversões](analytics-conversions.md)
- [Scoring comercial](scoring.md)
- [Logística e procedência](logistics.md)
- [Automações e monitoramento](operations.md)
- [Painel executivo](dashboard.md)
- [QA e segurança](qa.md)
- [Consolidação](release.md)
