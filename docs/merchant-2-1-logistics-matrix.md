# Gringa Style — Merchant 2.1: Matriz Logística, Diagnóstico Search Console e Auditoria de Conformidade

> Documento técnico e operacional de referência para a evolução **Merchant 2.1** (`lib/merchant.ts`, `lib/merchant-xml.ts`, `lib/merchant-schema.ts`, `lib/shipping.ts`).
> Todos os valores ainda não medidos fisicamente permanecem explicitamente marcados como **`A preencher`** ou **`A cotar`** — **nenhum peso, dimensão, GTIN, MPN ou prazo de trânsito foi inventado**.

---

## 1. Diagnóstico de Causa Raiz — Avisos do Google Search Console

| Aviso no Search Console | Causa Raiz Técnica (Pré-2.1) | Solução Implementada no Merchant 2.1 |
|---|---|---|
| **Identificador global ausente** (`gtin` / `mpn` / `identifier_exists`) | Na matriz `supabase/templates/merchant_2_0_from_matrix.sql`, os 22 produtos iniciaram com `gtin = NULL`, `mpn = NULL` e `identifier_exists = NULL` (automático). `resolveMerchantIdentifiers` em `lib/merchant.ts` corretamente não fabrica identificadores, omitindo `gtin`/`mpn` no XML e JSON-LD até confirmação real. | Mantida a política anti-fabricação. Os 22 itens ficam mapeados na Seção 2 para preenchimento de: **(a)** `identifier_exists = false` em itens artesanais/próprios sem código de barras ou MPN formal; **(b)** `brand` + `mpn` em itens próprios com SKU de fabricante; **(c)** `gtin` (EAN-13 GS1 Mod-10) + `mpn` em revenda de terceiros (Bracol, Steelflex, Oudopanda, Tefuwane, Búfalo CWB). |
| **`shippingRate` ausente em `OfferShippingDetails`** | `components/SEO/StructuredData.tsx` (`buildShippingDetails`) emitia incondicionalmente `shippingDetails` com `shippingDestination` (`BR`) e `deliveryTime.handlingTime` para **todos** os produtos, mesmo quando o frete era cotado dinamicamente por CEP (SuperFrete/Correios) ou confirmado manualmente. O Google exige `shippingRate` sempre que `shippingDetails` é declarado. | `lib/merchant-schema.ts` (`buildConditionalShippingDetails`) e `lib/merchant-xml.ts` (`<g:shipping>`) passam a emitir frete **somente** quando `resolved.canEmitShippingDetails === true` (`shipping_mode === 'free'` ou `shipping_mode === 'fixed'` com `shipping_rate >= 0`). Para `'manual'` e `'calculated'`, o bloco `shippingDetails` / `<g:shipping>` é **omitido** por completo, evitando declaração parcial inválida. |
| **`transitTime` ausente em `OfferShippingDetails`** | Não existiam campos de prazo de trânsito (`min_transit_time`, `max_transit_time`) no catálogo nem modelo de política regional (`ShippingPolicyRecord`); `deliveryTime` incluía apenas `handlingTime`. | Adicionados `min_transit_time` e `max_transit_time` (inteiros `0..365`, `min <= max`) em `lib/merchant.ts` com fallback de `ShippingPolicyRecord`. Tanto o JSON-LD quanto o `<g:shipping>` no XML emitem `transitTime` **exclusivamente** quando `canEmitShippingDetails === true` **e** `hasCompleteTransitTime === true`. |

---

## 2. Matriz Logística Completa dos 22 Produtos (6 Grupos de `shipping_label`)

Agrupamento oficial conforme `MERCHANT_LOGISTICS_GROUPS` em `lib/merchant.ts`:
- `mascaras` — **Máscaras** (*Máscaras personalizadas e caldeira*) — **4 produtos**
- `vestuario` — **Vestuário e bonés** (*Camisetas, camisas e bonés*) — **8 produtos**
- `acessorios` — **Acessórios** (*Cabos, carneiras, óculos e mochilas*) — **5 produtos**
- `equipamentos_tig` — **Equipamentos TIG** (*Tochas e consumíveis*) — **2 produtos**
- `lentes` — **Lentes** (*Lentes passivas e automáticas*) — **2 produtos**
- `calcados` — **Calçados** (*Botas*) — **1 produto**

> **Total:** `4 + 8 + 5 + 2 + 2 + 1 = 22 produtos` (alinhado 1:1 com `supabase/templates/merchant_2_0_from_matrix.sql`).

### 2.1 Grupo `mascaras` (4 produtos)
| ID | Produto (`merchant_title`) | Brand | Availability | `custom_label_0` / `custom_label_4` | `shipping_label` | `shipping_mode` | `weight` (kg) | Dimensões C×L×A (cm) | `min/max_handling_time` (dias) | `min/max_transit_time` (dias) | Identificadores (`gtin` / `mpn` / `identifier_exists`) |
|---:|---|---|---|---|---|---|---|---|---|---|---|
| **28** | Máscara de Solda Personalizada Gringa Style em Couro Legítimo | Gringa Style | `in_stock` | `mascaras` / `sob_encomenda` | `mascaras` (A aplicar) | `calculated` ou `manual` (A definir) | A preencher | A preencher | A preencher (fallback motor: 5–10d) | A preencher / política | A preencher (`identifier_exists` / MPN) |
| **35** | Máscara de Solda Personalizada Gringa Style Modelo 2027 | Gringa Style | `in_stock` | `mascaras` / `sob_encomenda` | `mascaras` (A aplicar) | `calculated` ou `manual` (A definir) | A preencher | A preencher | A preencher (fallback motor: 5–10d) | A preencher / política | A preencher (`identifier_exists` / MPN) |
| **31** | Máscara de Solda Gringa Style Sand Croco | Gringa Style | `in_stock` | `mascaras` / `sob_encomenda` | `mascaras` (A aplicar) | `calculated` ou `manual` (A definir) | A preencher | A preencher | A preencher (fallback motor: 5–10d) | A preencher / política | A preencher (`identifier_exists` / MPN) |
| **33** | Máscara de Solda Compacta para Caldeiraria Gringa Style | Gringa Style | `in_stock` | `mascaras` / `sob_encomenda` | `mascaras` (A aplicar) | `calculated` ou `manual` (A definir) | A preencher | A preencher | A preencher (fallback motor: 5–10d) | A preencher / política | A preencher (`identifier_exists` / MPN) |

### 2.2 Grupo `vestuario` (8 produtos)
| ID | Produto (`merchant_title`) | Brand | Availability | `custom_label_0` / `custom_label_4` | `shipping_label` | `shipping_mode` | `weight` (kg) | Dimensões C×L×A (cm) | `min/max_handling_time` (dias) | `min/max_transit_time` (dias) | Identificadores & Atributos Pendentes |
|---:|---|---|---|---|---|---|---|---|---|---|---|
| **6** | Camisa de Soldador Manga Longa Gringa Style | Gringa Style | `in_stock` | `vestuario` / `sob_encomenda` | `vestuario` (A aplicar) | `calculated` ou `manual` (A definir) | A preencher | A preencher | A preencher | A preencher / política | A preencher (`size`, `color`, `gender`, `age_group`, MPN/GTIN) |
| **8** | Boné Gringa Style Aba Curva | Gringa Style | `in_stock` | `bones` / `sob_encomenda` | `vestuario` (A aplicar) | `calculated` ou `manual` (A definir) | A preencher | A preencher | A preencher | A preencher / política | A preencher (`size`, `color`, `gender`, `age_group`, MPN/GTIN) |
| **12** | Boné Snapback Gringa Style com Bordado 3D | Gringa Style | `in_stock` | `bones` / `sob_encomenda` | `vestuario` (A aplicar) | `calculated` ou `manual` (A definir) | A preencher | A preencher | A preencher | A preencher / política | A preencher (`size`, `color`, `gender`, `age_group`, MPN/GTIN) |
| **13** | Camiseta Gringa Style & Oudopanda Edição Soldador | Gringa Style | `in_stock` | `vestuario` / `sob_encomenda` | `vestuario` (A aplicar) | `calculated` ou `manual` (A definir) | A preencher | A preencher | A preencher | A preencher / política | A preencher (`size`, `color`, `gender`, `age_group`, MPN/GTIN) |
| **14** | Camiseta Gringa Style Artist Series com Estampa Autoral | Gringa Style | `in_stock` | `vestuario` / `sob_encomenda` | `vestuario` (A aplicar) | `calculated` ou `manual` (A definir) | A preencher | A preencher | A preencher | A preencher / política | A preencher (`size`, `color`, `gender`, `age_group`, MPN/GTIN) |
| **15** | Boné Gringa Style Classic Aba Curva Preto | Gringa Style | `in_stock` | `bones` / `sob_encomenda` | `vestuario` (A aplicar) | `calculated` ou `manual` (A definir) | A preencher | A preencher | A preencher | A preencher / política | A preencher (`size`, `gender`, `age_group`, MPN/GTIN; `color=Preto`) |
| **22** | Camiseta Gringa Style Coleção Copa do Mundo | Gringa Style | `in_stock` | `vestuario` / `sob_encomenda` | `vestuario` (A aplicar) | `calculated` ou `manual` (A definir) | A preencher | A preencher | A preencher | A preencher / política | A preencher (`size`, `color`, `gender`, `age_group`, MPN/GTIN) |
| **24** | Camiseta Gringa Style Obra-Prima TIG | Gringa Style | `in_stock` | `vestuario` / `sob_encomenda` | `vestuario` (A aplicar) | `calculated` ou `manual` (A definir) | A preencher | A preencher | A preencher | A preencher / política | A preencher (`size`, `color`, `gender`, `age_group`, MPN/GTIN) |

### 2.3 Grupo `acessorios` (5 produtos)
| ID | Produto (`merchant_title`) | Brand | Availability | `custom_label_0` / `custom_label_4` | `shipping_label` | `shipping_mode` | `weight` (kg) | Dimensões C×L×A (cm) | `min/max_handling_time` (dias) | `min/max_transit_time` (dias) | Identificadores (`gtin` / `mpn` / `identifier_exists`) |
|---:|---|---|---|---|---|---|---|---|---|---|---|
| **30** | Cabo de Madeira Anatômico para Tocha TIG Gringa Style | Gringa Style | `in_stock` | `acessorios_tig` / `sob_encomenda` | `acessorios` (A aplicar) | `calculated` ou `manual` (A definir) | A preencher | A preencher | A preencher | A preencher / política | A preencher (`identifier_exists` / MPN) |
| **32** | Cabo Personalizado para Tocha TIG Gringa Style | Gringa Style | `in_stock` | `acessorios_tig` / `sob_encomenda` | `acessorios` (A aplicar) | `calculated` ou `manual` (A definir) | A preencher | A preencher | A preencher | A preencher / política | A preencher (`identifier_exists` / MPN) |
| **23** | Óculos de Proteção Steelflex Neon | Steelflex | `in_stock` | `epis` / `sob_encomenda` | `acessorios` (A aplicar) | `calculated` ou `manual` (A definir) | A preencher | A preencher | A preencher | A preencher / política | A preencher (`gtin` + `mpn` do fabricante Steelflex) |
| **20** | Mochila Búfalo CWB Tech & Safe | Búfalo CWB | `in_stock` | `acessorios` / `sob_encomenda` | `acessorios` (A aplicar) | `calculated` ou `manual` (A definir) | A preencher | A preencher | A preencher | A preencher / política | A preencher (`gtin` + `mpn` Búfalo CWB) |
| **34** | Carneira Exclusiva para Máscara de Solda Gringa Style | Gringa Style | `in_stock` | `acessorios_mascaras` / `sob_encomenda` | `acessorios` (A aplicar) | `calculated` ou `manual` (A definir) | A preencher | A preencher | A preencher | A preencher / política | A preencher (`identifier_exists` / MPN) |

### 2.4 Grupo `equipamentos_tig` (2 produtos)
| ID | Produto (`merchant_title`) | Brand | Availability | `custom_label_0` / `custom_label_4` | `shipping_label` | `shipping_mode` | `weight` (kg) | Dimensões C×L×A (cm) | `min/max_handling_time` (dias) | `min/max_transit_time` (dias) | Identificadores (`gtin` / `mpn` / `identifier_exists`) |
|---:|---|---|---|---|---|---|---|---|---|---|---|
| **4** | Kit de Consumíveis para Tochas TIG com Estojo Gringa Style | Gringa Style | `in_stock` | `acessorios_tig` / `sob_encomenda` | `equipamentos_tig` (A aplicar) | `calculated` ou `manual` (A definir) | A preencher | A preencher | A preencher | A preencher / política | A preencher (`identifier_exists` / MPN) |
| **5** | Tocha de Solda TIG WP-26 | **A preencher** (`NULL` na matriz) | `in_stock` | `acessorios_tig` / `sob_encomenda` | `equipamentos_tig` (A aplicar) | `calculated` ou `manual` (A definir) | A preencher | A preencher | A preencher | A preencher / política | A preencher (`brand`, `gtin`, `mpn`) |

### 2.5 Grupo `lentes` (2 produtos)
| ID | Produto (`merchant_title`) | Brand | Availability | `custom_label_0` / `custom_label_4` | `shipping_label` | `shipping_mode` | `weight` (kg) | Dimensões C×L×A (cm) | `min/max_handling_time` (dias) | `min/max_transit_time` (dias) | Identificadores (`gtin` / `mpn` / `identifier_exists`) |
|---:|---|---|---|---|---|---|---|---|---|---|---|
| **3** | Lente de Solda Passiva Oudopanda | Oudopanda | `in_stock` | `lentes` / `sob_encomenda` | `lentes` (A aplicar) | `calculated` ou `manual` (A definir) | A preencher | A preencher | A preencher | A preencher / política | A preencher (`gtin` + `mpn` Oudopanda) |
| **27** | Lente Automática de Solda Tefuwane Lake Michigan | Tefuwane | **A definir** (`NULL` na matriz) | `lentes` / `sob_encomenda` | `lentes` (A aplicar) | `calculated` ou `manual` (A definir) | A preencher | A preencher | A preencher | A preencher / política | A preencher (`gtin` + `mpn` Tefuwane + `availability_date` se pré-venda/backorder) |

### 2.6 Grupo `calcados` (1 produto)
| ID | Produto (`merchant_title`) | Brand | Availability | `custom_label_0` / `custom_label_4` | `shipping_label` | `shipping_mode` | `weight` (kg) | Dimensões C×L×A (cm) | `min/max_handling_time` (dias) | `min/max_transit_time` (dias) | Identificadores & Atributos Pendentes |
|---:|---|---|---|---|---|---|---|---|---|---|---|
| **19** | Bota de Segurança Bracol Detroit Pro Cano Médio Preta e Vermelha | Bracol | `in_stock` | `epis` / `sob_encomenda` | `calcados` (A aplicar) | `calculated` ou `manual` (A definir) | A preencher | A preencher | A preencher | A preencher / política | A preencher (`size`, `gender`, `age_group`, `gtin` por numeração, `mpn` Bracol) |

---

## 3. Tabela de Referência de Frete Regional e Configuração no Google Merchant Center

### 3.1 Origem Logística
- **CEP de origem:** `18207-185` (Itapetininga/SP — conforme `lib/shipping.ts`).
- **Cálculo em tempo real na loja:** SuperFrete (PAC/SEDEX) usando `weight` e dimensões reais (`shipping_length`, `shipping_width`, `shipping_height`) quando preenchidos, respeitando mínimos operacionais dos Correios (`24 × 16 × 15 cm`).

### 3.2 Template Regional (`BRAZIL_SHIPPING_REGIONS`) — Preenchimento após Cotação Real
> Preencher após pesar e medir as caixas reais de cada grupo e simular na SuperFrete partindo do CEP `18207-185`.

| `shipping_label` | `SP` (R$ / dias) | `Sudeste` (RJ/MG/ES) | `Sul` (PR/SC/RS) | `Centro-Oeste` (DF/GO/MS/MT) | `Nordeste` | `Norte` |
|---|---|---|---|---|---|---|
| `mascaras` | A cotar | A cotar | A cotar | A cotar | A cotar | A cotar |
| `vestuario` | A cotar | A cotar | A cotar | A cotar | A cotar | A cotar |
| `acessorios` | A cotar | A cotar | A cotar | A cotar | A cotar | A cotar |
| `equipamentos_tig` | A cotar | A cotar | A cotar | A cotar | A cotar | A cotar |
| `lentes` | A cotar | A cotar | A cotar | A cotar | A cotar | A cotar |
| `calcados` | A cotar | A cotar | A cotar | A cotar | A cotar | A cotar |

### 3.3 Passo a Passo no Google Merchant Center
1. Acesse **Configurações e ferramentas → Frete e devoluções → Serviços de frete → Adicionar serviço de frete** (País: **Brasil**, Moeda: **BRL**).
2. Configure **um serviço por `shipping_label`** (ou agrupe labels com a mesma tabela) vinculando exatamente os rótulos: `mascaras`, `vestuario`, `acessorios`, `equipamentos_tig`, `lentes`, `calcados`.
3. Em **Prazo de entrega**, separe:
   - **Prazo de manuseio (`handling_time`)**: já enviado por produto no feed XML (`<g:min_handling_time>` e `<g:max_handling_time>`), diferenciando pronta entrega (1–2 dias) vs. sob encomenda (5–10 dias ou prazo específico).
   - **Prazo de trânsito (`transit_time`)**: configure por região brasileira no Merchant Center conforme os prazos reais de PAC/SEDEX a partir de Itapetininga/SP (`18207-185`).
4. Em **Custo do frete**:
   - Enquanto os produtos estiverem em `shipping_mode = 'calculated'` ou `'manual'`, configure a tabela regional no painel do Merchant Center com base nos valores reais cotados (evitando discrepância com o frete exibido ao cliente no carrinho/CEP).
   - Apenas produtos com frete verdadeiramente grátis (`shipping_mode = 'free'`) ou tarifa única fixa nacional (`shipping_mode = 'fixed'` + `shipping_rate`) emitirão `<g:shipping>` diretamente no XML e `shippingDetails` no JSON-LD.

---

## 4. Auditoria Jurídico-Comercial: Política de Devoluções e Fluxo de Checkout

### 4.1 Auditoria: `FreeReturn` vs. `/devolucao-e-reembolso`
A página pública `app/devolucao-e-reembolso/page.tsx` define duas regras distintas:
1. **Seção 1 — Direito de Arrependimento (produtos padrão):** 7 dias corridos após o recebimento, produto na embalagem original sem uso, custo do frete de retorno por conta da Gringa Style → mapeado em `buildMerchantReturnPolicy()` (`lib/merchant-schema.ts`) como:
   - `returnPolicyCategory`: `https://schema.org/MerchantReturnFiniteReturnWindow`
   - `merchantReturnDays`: `7`
   - `returnMethod`: `https://schema.org/ReturnByMail`
   - `returnFees`: `https://schema.org/FreeReturn`
2. **Seção 3 — Máscaras Personalizadas:** *"Atenção Soldador: Máscaras feitas sob encomenda são exclusivas. Devoluções só são aceitas em caso de erro na personalização ou defeito técnico."*
   - **Inconsistência corrigida:** Antes da 2.1, `StructuredData.tsx` emitia `FreeReturn` + janela de 7 dias para as máscaras personalizadas (IDs 28, 35, 31, 33), contradizendo a Seção 3 da política publicada.
   - **Correção 2.1:** `isPersonalizedCustomProduct(product)` identifica máscaras personalizadas/sob encomenda e `buildMerchantReturnPolicy()` passa a emitir `https://schema.org/MerchantReturnNotPermitted` com `merchantReturnLink` apontando para `/devolucao-e-reembolso` (preservando a garantia legal de 90 dias para defeito técnico informada na página).

### 4.2 Auditoria Crítica: Checkout Assistido via WhatsApp vs. Políticas do Google Merchant Center
- **Estado atual observado no código:**
  - Em `app/carrinho/page.tsx` (linha 729) e `components/modals/DirectPurchaseModal.tsx` (linha 474), após o cliente preencher endereço e escolher forma de pagamento, o botão de finalização redireciona para `wa.me` (`buildWhatsAppUrl(message)`) para recebimento das instruções finais de pagamento (e confirmação de frete caso não tenha selecionado cotação).
- **Risco de reprovação no Google Merchant Center (Shopping Ads / Listagens Gratuitas):**
  - As políticas de **checkout e pagamento do Google Merchant Center** exigem que qualquer usuário possa concluir a compra e efetuar o pagamento **inteiramente online dentro do próprio site** (ou gateway integrado), com cálculo completo de frete e preço final visível antes do pagamento — **sem obrigar atendimento manual via WhatsApp/chat** para finalizar o pedido.
  - Em listagens orgânicas e Rich Results (Search Console), o JSON-LD não é bloqueado pelo WhatsApp, **porém** para aprovação plena de Shopping Ads e verificação comercial no Merchant Center, o fechamento exclusivamente via WhatsApp é ponto crítico de reprovação (*"Checkout incompleto / pagamento não disponível diretamente no site"*).
- **Recomendação para Merchant 3.0 / Verificação Comercial:**
  - Integrar gateway de pagamento online direto no checkout do site (Pix com QR Code/copia e cola gerado automaticamente + Cartão de Crédito via Mercado Pago, Asaas, Pagar.me ou Stripe BR) com confirmação automática de pedido no Supabase.
  - Manter o WhatsApp como canal **opcional** de suporte e alinhamento de personalização pós-compra ou pré-venda.

---

## 5. Comparativo Técnico (Antes × Depois) e Checklist Pós-Publicação

### 5.1 Comparativo Técnico
| Dimensão | Antes (Merchant 2.0) | Depois (Merchant 2.1) |
|---|---|---|
| **JSON-LD `Offer.shippingDetails`** | Sempre emitido com `handlingTime` e **sem** `shippingRate` / `transitTime` → gerava avisos no Search Console. | Emitido **apenas** quando `canEmitShippingDetails === true` (`free` ou `fixed` válido). Inclui `shippingRate` (`MonetaryAmount` BRL) e `transitTime` condicional (somente se `min_transit_time` e `max_transit_time` completos). |
| **JSON-LD `hasMerchantReturnPolicy`** | `FreeReturn` + 7 dias para 100% dos produtos (conflito com Seção 3 em máscaras sob encomenda). | `MerchantReturnNotPermitted` para máscaras personalizadas/sob encomenda (`isPersonalizedCustomProduct`); `MerchantReturnFiniteReturnWindow` (7d + `FreeReturn`) para demais itens. |
| **Feed XML (`lib/merchant-xml.ts`)** | Emitia `<g:shipping_weight>` e `<g:shipping_label>` sem dimensões e sem `<g:shipping>` condicional. | Emite `<g:shipping_length>`, `<g:shipping_width>`, `<g:shipping_height>` (cm) quando válidos; emite `<g:shipping>` (com `country=BR`, `service`, `price` e `min/max_transit_time` condicionais) somente para `free`/`fixed` válidos. |
| **Cotação SuperFrete/Correios (`lib/shipping.ts`)** | Selecionava apenas `id, nome, weight` e calculava dimensões por fórmula baseada em peso. | Seleciona `shipping_length, shipping_width, shipping_height` com fallback cascata (`isColumnMissingError`) e usa cubagem real agregada (máximo C/L e soma A×qtd, respeitando mínimo `24×16×15 cm`) quando todos os itens têm dimensões. |
| **Diagnóstico (`lib/merchant.ts`)** | Sem validação de taxa/dimensões/trânsito nem `ShippingPolicyRecord`. | Novos códigos `INVALID_SHIPPING_RATE`, `INVALID_TRANSIT_TIME`, `INVALID_DIMENSIONS` (erros) e `MISSING_DIMENSIONS` (warning), além de resolução por `shipping_policy_id` e `shipping_label`. |

### 5.2 Checklist Pós-Publicação (Search Console & Rich Results Test)
1. **Rich Results Test (Google):**
   - Testar 1 URL de máscara personalizada (ex.: Couro Legítimo ID 28): validar `MerchantReturnNotPermitted`, ausência de `shippingDetails` se `shipping_mode` for `manual`/`calculated`, zero erros e zero avisos de `shippingRate`/`transitTime`.
   - Testar 1 URL de produto com frete fixo ou grátis configurado: validar `shippingDetails.shippingRate` em `BRL` e `deliveryTime.transitTime` (se configurado).
   - Testar 1 URL de produto padrão (`vestuario` / `acessorios`): validar `MerchantReturnFiniteReturnWindow` (`7` dias + `FreeReturn`).
2. **Google Search Console → Produtos / Listagens de Comerciantes:**
   - Solicitar **Validação de correção** nos avisos anteriores de `shippingRate` e `transitTime` após o deploy e aguardar reindexação.
   - Monitorar o relatório de `gtin`/`mpn` à medida que os identificadores reais forem preenchidos na matriz.
3. **Google Merchant Center:**
   - Verificar diagnóstico do feed XML (`/api/merchant-feed.xml` ou rota equivalente) confirmando ausência de `<g:shipping>` zerado indevido em itens `manual`/`calculated`.
   - Conferir vínculo dos 6 `shipping_label` com os serviços regionais cadastrados no painel do Merchant Center.
