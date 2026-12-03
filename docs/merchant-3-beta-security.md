# Gringa Style — Merchant 3.0 Beta: Segurança e Governança

## 1. Modelo de Segurança da Beta

1. **Autenticação Administrativa Obrigatória:** todas as 7 rotas em `/api/admin/merchant-intelligence/*` passam por `guardIntelligenceRequest()`, que valida a sessão HMAC v2 (`isAdminAuthenticated()`) antes de qualquer consulta.
2. **Fail-Closed por Feature Flag:** quando `MERCHANT_3_BETA_ENABLED` não está explicitamente ativa, todas as rotas retornam HTTP `503` (`beta_disabled`), mantendo a Alpha.4.1 intacta.
3. **Proteção CSRF em Mutações:** as rotas `POST` (`/recommendations/transition` e `/recalculate`) validam `isSameOrigin(origin, host)` além do cookie `HttpOnly` de sessão.
4. **Cabeçalhos No-Store e Redação:** todas as respostas incluem `Cache-Control: no-store` e erros passam por `redactSensitiveText()`, impedindo vazamento de stack traces, tokens ou credenciais.
5. **Validação Estrita de Entradas (`validation.ts`):** `productId`, `limit`, `offset`, `state`, `severity`, `category`, `stableKey` (`STABLE_KEY_PATTERN`) e `reason` (10–500 caracteres obrigatório para `ignored`).

## 2. Segurança em Banco de Dados (PostgreSQL / Supabase)

- **RLS habilitado** nas 4 novas tabelas (`product_health_scores`, `product_health_score_snapshots`, `shipping_quotes`, `optimization_suggestions`).
- **Privilégios mínimos:** `REVOKE ALL ON TABLE ... FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ... TO service_role;`.
- **RPCs blindadas (`SECURITY DEFINER`, `SET search_path = public, pg_temp`):** verificam `request.jwt.claims` e `role`, rejeitando qualquer papel diferente de `service_role`/`postgres`/`supabase_admin` com `ERRCODE = '42501'`.
- **Auditoria:** toda transição humana em `admin_transition_optimization_suggestion` grava evento em `public.audit_logs`.
- **Privacidade (PII-free):** `shipping_quotes` armazena apenas `cache_key` determinística e opções de tarifa, sem nomes, CPFs, e-mails ou endereços completos.

## 3. Restrições Absolutas Verificadas

- `sync_mode = 'xml_primary_api_readonly'` preservado.
- Escritas externas na Merchant API continuam bloqueadas (`writeLocked: true`).
- Cron automático continua desativado (`cronEnabled: false`).
- IA generativa continua desativada (`aiEnabled: false`).
- Nenhuma migration histórica foi alterada (hashes SHA-256 validados em `tests/infrastructure-final-gate.test.mts`).
- Nenhuma credencial ou segredo exposto no bundle `.open-next` ou nos pacotes ZIP (validado por `scripts/audit-open-next-secrets.mjs`).
