# Gringa Style — Merchant 3.0 Beta: Especificação de Shipping Intelligence

Módulo: `lib/merchant-intelligence/shipping/` (puro, determinístico, sem chamadas reais em testes).

## 1. Mapeamento da Infraestrutura Existente

- `lib/shipping.ts`: cálculo de pacote (atualmente estima peso por nome e dimensões padrão quando o cadastro está incompleto) e integração SuperFrete / Correios Exporta Fácil.
- `lib/shipping-rates.ts`: fallback nacional por faixas de CEP (`getNationalFallback`) e internacional (`getInternationalFallback`).
- `shipping_policies`: 6 políticas logísticas cadastradas no Supabase (`shipping_mode`, `default_rate`, prazos padrão e `regional_rates`).
- `components/ShippingEstimator.tsx` e `/api/shipping`: preservados integralmente na Beta (zero alteração em checkout ou preços).

## 2. Regras de Diagnóstico (`diagnostic.ts`)

1. **Validação estrita:** diferencia `missingFields` (ausentes/nulos) de `invalidFields` (`<= 0`, `NaN`, negativos ou `min > max`).
2. **Nunca inventa dados:** peso, dimensões, tarifas e prazos ausentes permanecem `null`. Sinaliza `checkoutWouldInventPackage = true` quando `resolvedMode === 'calculated'` e faltam dados reais.
3. **Separação obrigatória preparo × trânsito:** `handlingTimeDays` (fabricação/preparo) nunca é somado a `transitTime` (`productionTimeSeparatedFromTransit: true`).
4. **Frete manual ≠ frete grátis:** `isManual` e `isFree` são flags mutuamente independentes. Frete manual nunca é classificado como grátis.
5. **Fallback ≠ cotação oficial:** qualquer estimativa de contingência é marcada com `isFallback: true`, `source: 'estimated_fallback'` e `isOfficialQuote: false`.
6. **Diagnóstico regional:** valida todas as entradas de `regional_rates` da política vinculada (por `shipping_policy_id` ou `shipping_label`), detectando políticas inexistentes (`not_found`) ou inativas (`inactive`).

## 3. Chave de Cache PII-Free (`cache-key.ts`)

Formato: `sq:<provider>:<configVersion>:<stableHash128>`

Parâmetros obrigatoriamente incluídos na serialização canônica:
- `provider`, `configVersion`, `country`
- `originPostalCode` **completo** e `destinationPostalCode` **completo** (prefixos de CEP nunca são usados como equivalência de tarifa)
- `weightKg`, `lengthCm`, `widthCm`, `heightCm`
- `serviceCodes` (ordenados), `insuredValueCents`, `packagingType`
- **Zero dados pessoais:** nenhum nome, endereço, CPF, e-mail ou telefone é aceito ou armazenado.

## 4. Provedores e Disponibilidade (`providers.ts` & `cache.ts`)

- Adaptadores normalizados para **SuperFrete** e **Correios**, com taxonomia explícita de falhas: `not_configured`, `timeout`, `network`, `http_5xx`, `http_4xx`, `auth`, `malformed`, `empty_options`.
- **Honestidade operacional (`assessProviderAvailability`):** ter token configurado no ambiente **não** comprova comunicação bem-sucedida com o provedor — o painel informa explicitamente quando não houve cotação ao vivo verificada.
- **TTLs padrão:** sucesso `1800s`, vazio `300s`, falha transitória `120s`, falha de autenticação `600s`. Alteração de `configVersion` invalida automaticamente entradas anteriores.
