# Agente 5 — Performance comercial

A fórmula `merchant-comm-2.0` usa a janela de 28 dias que termina três dias antes do recálculo, a janela equivalente anterior e o escopo Merchant BR, loja online, orgânico. A latência de três dias é uma configuração operacional inicial. O nível de observação continua associado a cada conjunto de dados.

| Sinal | Peso nominal | Normalização |
| --- | --- | --- |
| CTR Merchant | 45% | Cliques / impressões, com escala linear até 3% |
| Tendência Merchant | 20% | Comparação de impressões diárias observadas com a janela anterior. Variação relativa de -100% a +100% mapeada para 0 a 100 |
| Adição a carrinho GA4 | 20% | Itens adicionados / itens vistos, com escala linear até 8% |
| Desempenho relativo | 15% | Percentil do CTR entre produtos maduros da mesma categoria e faixa de preço em potências de dois |

As escalas de 3% e 8% são parâmetros internos de cálculo. O resultado exige idade conhecida de pelo menos 28 dias, 21 dias coletados e observados no escopo, pelo menos 100 impressões e coleta feita nos últimos sete dias. A tendência exige o mesmo mínimo de dias e impressões no período anterior. GA4 exige 50 itens visualizados. A faixa relativa exige quatro pares elegíveis. Pesos válidos são renormalizados.

Receita líquida confirmada é exibida no nível da loja. Conversões por produto são evidência descritiva de pedidos confirmados e associados. Atribuição de receita por item após descontos, geração de leads por produto e comparação de ciclos de compra ainda dependem de dados verificáveis. Contagens de itens do GA4 usam identidade numérica produzida pelo site. O Search Console usa comparações de URLs conhecidas como evidência SEO.

Recomendações versionadas registram fonte, período, escopo, atualidade, volumes, impacto e esforço. A resolução automática de recomendações comerciais exige regras adicionais de reavaliação. Nesta entrega essas recomendações permanecem disponíveis para decisão administrativa. O motor separa Saúde Técnica, Confiança dos Dados, Performance Comercial e Commerce Readiness.
