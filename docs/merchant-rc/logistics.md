# Agente 6 — Logística e procedência

A logística Beta, o estimador público, o checkout, o feed XML e o Schema.org continuam usando seus contratos existentes. A camada RC lê evidências versionadas e permite importar, revisar, aprovar e consultar histórico por produto. A API administrativa é protegida por sessão, origem e flag. A opção de resolver embalagem para uso público exige a Stable e a flag de logística pública.

| Atributos | Unidade persistida | Fonte elegível para cotação oficial | Situação inicial informada |
| --- | --- | --- | --- |
| Peso do produto | kg ou g | Medição ou fabricante verificado, com aplicabilidade | Ausente nos campos Merchant |
| Peso embalado | kg ou g | Medição do pacote ou fonte verificada sobre a embalagem real | Pendente de medição |
| Comprimento, largura e altura do produto | cm ou mm | Medição ou fabricante verificado, com aplicabilidade | Ausentes nos campos Merchant |
| Comprimento, largura e altura da embalagem | cm ou mm | Medição ou documentação verificada da embalagem do produto final | Pendentes de medição |
| Fabricação, postagem e trânsito | Dias úteis, mínimos e máximos | Evidência aprovada por prazo e atributo | Avaliação individual |
| Produto-base | Referência de origem | Evidência contextual com aplicabilidade a validar | Exemplo do proprietário: Boxer BS45 em máscaras personalizadas |

O baseline informado registra o mesmo pacote legado de 0,3 kg, 16 × 11 × 2 cm em 22 produtos. A matriz marca o padrão como potencial default. A RC só publica pacote oficial a partir de peso e três dimensões completas aprovadas, rejeitando a combinação genérica. Referências de varejista, produto-base, valores estimados e origem desconhecida ficam em estágio preliminar. A aprovação mantém histórico de estado, data, responsável e referência. O GTIN e o MPN do produto-base continuam fora da resolução logística.

| Caminho | Fonte | Efeito RC |
| --- | --- | --- |
| `lib/shipping.ts`, `/api/shipping`, ShippingEstimator e checkout | Fluxo público e campos legados | Comportamento preservado |
| `lib/shipping-rates.ts` | Estimativas regionais de fallback | Reutilizado como simulação identificada e contingência |
| Merchant XML, Schema.org e políticas regionais | Resolver comercial e campos Merchant | Evidência preliminar fica fora desses contratos |
| Motor Beta | Peso e dimensões Merchant existentes | Proteção e cache Beta preservados |
| Procedência RC | Histórico de atributos e decisões administrativas | Fonte de embalagem canônica após validação |
| SuperFrete e Correios | Adaptadores existentes por escopo | Cálculo real exige pacote aprovado, CEP exato e provedor configurado |

O cache oficial usa CEP integral, medidas, prova aprovada, valor segurado, provedor e carimbo da política. A simulação e a cotação manual retornam sem cache oficial. O cache oficial aplica TTLs diferentes para sucesso, vazio e falhas. PostgreSQL limita um lease ativo por chave, conta chamadas por provedor e aplica orçamento global. Estado ocupado exige nova tentativa e o lease expira se a execução for interrompida.

A certificação ao vivo do SuperFrete e do cache permanece pendente de medidas físicas, ambiente autorizado e testes de conectividade. Correios direto permanece dependente de configuração. Consulte [QA](qa.md) para o escopo dos testes realizados.
