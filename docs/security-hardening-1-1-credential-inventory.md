# Inventário de Credenciais e Auditoria Sanitizada — Security Hardening 1.1

> **Regra Absoluta de Segurança:** Este documento é **100% sanitizado**. Nenhum valor real de senha, JWT, chave de API, chave privada ou token é reproduzido aqui.  
> **Escopo:** Auditoria de infraestrutura Cloudflare/OpenNext, variáveis de ambiente no código, arquivos rastreados e histórico completo do Git (**366 commits**).

---

## 1. Resumo Executivo da Auditoria

| Indicador | Resultado Confirmado |
| --- | --- |
| Cloudflare Secrets cadastrados no Worker `gringa-style-loja` | **0** (`[]`) |
| `wrangler.jsonc` | Rastreado no Git; no `HEAD` (`ff7c01c`+) não contém segredos, mas **expôs 5 segredos reais no commit histórico `d58ffa7` (2026-11-17)** |
| `.env.local` | Existe localmente com 11 chaves; **não rastreado pelo Git** e protegido por `.gitignore` |
| Commits escaneados no histórico Git | **366 commits** (todos os branches/refs locais) |
| Exposições reais confirmadas no histórico Git | `d58ffa7` (`wrangler.jsonc`), `84fca2a` / `a467bb6` (`app/api/shipping/route.ts`), `db1938b` (`scripts/migrate-images.mjs`) |
| Senha administrativa (`ADMIN_PASSWORD`) | **Comprometida** (exposta no histórico `d58ffa7` e revelada em relatório anterior) — **rotação imediata prioritária** |
| Trigger legado em produção (`trigger_push_on_insert`) | Ainda ativo em produção (`evgabdhvekmdhfvzteow`), contendo JWT legado de `tsilaaurmpahookyanbe` (removido pelo Security Hotfix 1.0) |

---

## 2. Classificação Completa das Variáveis de Ambiente

### 2.1 Cloudflare Secrets Obrigatórios (Nunca em `wrangler.jsonc`)

| Variável | Uso em Runtime | Onde é Lida | Estado Atual | Gravidade |
| --- | --- | --- | --- | --- |
| `ADMIN_PASSWORD` | Login e derivação da assinatura de sessão admin | [auth.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/app/actions/auth.ts), [login/route.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/app/api/admin/login/route.ts), [admin-password.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/admin-password.ts), [admin-session-core.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/admin-session-core.ts) | Sem Secret no Worker; exposta anteriormente (`d58ffa7` + relatório) | **Crítica** |
| `ADMIN_SESSION_SECRET` | Segredo adicional combinado com `ADMIN_PASSWORD` para HMAC-SHA256 da sessão `admin_session` | [admin-session-core.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/admin-session-core.ts) | Ausente em `.env.local` e sem Secret no Worker | **Crítica** |
| `SUPABASE_SERVICE_ROLE_KEY` | Cliente administrativo (`service_role`), feed XML e fallback de assinatura `payment-access` | [supabase-admin.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/supabase-admin.ts), [google-feed/route.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/app/api/google-feed/route.ts), [payment-access.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/payment-access.ts) | Variável convencional no Worker; exposta no commit `d58ffa7` | **Crítica** |
| `R2_ACCESS_KEY_ID` | Upload S3-compatível para Cloudflare R2 | [r2.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/r2.ts), [compress-r2-images.mjs](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/compress-r2-images.mjs) | Variável convencional no Worker; exposta no commit `d58ffa7` | **Crítica** |
| `R2_SECRET_ACCESS_KEY` | Chave secreta S3-compatível do R2 | [r2.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/r2.ts), [compress-r2-images.mjs](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/compress-r2-images.mjs) | Variável convencional no Worker; exposta no commit `d58ffa7` | **Crítica** |
| `SUPERFRETE_TOKEN` | Cotação de frete nacional via API SuperFrete | [shipping.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/shipping.ts), [merchant-sync-runner.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/merchant-sync-runner.ts) | Variável convencional no Worker; exposta em `d58ffa7`, `84fca2a`, `a467bb6` | **Alta** |

### 2.2 Outras Variáveis Sensíveis / Cloudflare Secrets Opcionais ou Futuras

| Variável | Uso em Runtime | Onde é Lida | Observação |
| --- | --- | --- | --- |
| `PAYMENT_ACCESS_SECRET` | Chave HMAC dedicada para tokens de pagamento de rifa (`24h` TTL) | [payment-access.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/payment-access.ts) | Recomendado configurar para desacoplar tokens de pagamento da rotação da chave Supabase |
| `UPSTASH_REDIS_REST_URL` | Endpoint REST Redis para rate limiting distribuído e cache OAuth | [admin-rate-limit.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/admin-rate-limit.ts), [middleware.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/middleware.ts), [google-oauth-redis-cache.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/google-oauth-redis-cache.ts) | Opcional (fallback local ativo se ausente) |
| `UPSTASH_REDIS_REST_TOKEN` | Token Bearer do Upstash Redis | [admin-rate-limit.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/admin-rate-limit.ts), [middleware.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/middleware.ts), [google-oauth-redis-cache.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/google-oauth-redis-cache.ts) | Secret se Upstash for habilitado |
| `CORREIOS_TOKEN` / `CORREIOS_CARTAO` | Cotação internacional Correios (com fallback automático se ausente) | [shipping.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/shipping.ts), [merchant-sync-runner.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/merchant-sync-runner.ts) | Secret se frete internacional online for ativado |
| `INDEXNOW_KEY` | Submissão de URLs ao IndexNow | [indexnow.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/indexnow.ts), [submit-indexnow.mjs](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/submit-indexnow.mjs) | Secret/variável de servidor; `lib/indexnow.ts` também tem verificação de arquivo público correspondente |
| `CRON_SECRET` | Autenticação Bearer do endpoint `/api/cron/merchant-sync` | [cron/merchant-sync/route.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/app/api/cron/merchant-sync/route.ts), [merchant-sync-runner.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/merchant-sync-runner.ts) | Obrigatório apenas ao ativar cron do Merchant 3.0 |
| `GOOGLE_SERVICE_ACCOUNT_JSON` (ou `GOOGLE_SA_CLIENT_EMAIL` + `GOOGLE_SA_PRIVATE_KEY` + `GOOGLE_SA_PROJECT_ID`) | OAuth2 Service Account para Google Merchant API (fase futura) | [google-auth.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/google-auth.ts) | Manter vazio até configuração Google Cloud |
| `PUSH_WEBHOOK_SECRET`, `VAPID_PRIVATE_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_SUBJECT` | Edge Function `send-push` no Supabase (nunca no Worker Cloudflare) | [supabase/functions/send-push/index.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/functions/send-push/index.ts) | Configurados como **Supabase Edge Function Secrets** quando push for modernizado |
| `OLD_SUPABASE_SERVICE_KEY` | Script manual legado de migração de imagens | [scripts/migrate-images.mjs](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/migrate-images.mjs) | Uso local eventual apenas; **não** configurar em produção |

### 2.3 Variáveis Públicas / Não Confidenciais (Podem Permanecer em `wrangler.jsonc` `"vars"`)

- `NEXT_PUBLIC_SUPABASE_URL` — URL pública do projeto Supabase (`evgabdhvekmdhfvzteow.supabase.co`).
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` — Chave pública `anon` (propositalmente pública no navegador; protegida por RLS e grants por coluna após o Hotfix 1.0).
- `NEXT_PUBLIC_R2_PUBLIC_URL` — Domínio público CDN R2 (`r2.dev`).
- `NEXT_PUBLIC_PIX_KEY` — Chave PIX pública exibida no checkout de rifa/loja.
- `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_WHATSAPP_NUMBER`, `NEXT_PUBLIC_GA_ID`, `NEXT_PUBLIC_CLARITY_ID`, `NEXT_PUBLIC_AHREFS_KEY`, `NEXT_PUBLIC_VAPID_PUBLIC_KEY` — Identificadores públicos de frontend.
- `R2_ACCOUNT_ID`, `R2_BUCKET_NAME` — Identificadores não secretos de bucket/conta (requerem `R2_ACCESS_KEY_ID` e `R2_SECRET_ACCESS_KEY` para autenticar).
- `MERCHANT_3_ALPHA_ENABLED` — Flag booleana (`false` em produção até autorização explícita).

---

## 3. Distinção nos Arquivos Atuais vs. Histórico Git

### 3.1 Arquivos Atuais no `HEAD` que Referenciam Variáveis (Todos Legítimos / Sanitizados)

| Categoria | Arquivos | Classificação |
| --- | --- | --- |
| Código de runtime (`process.env.*` / `Deno.env.get`) | `app/actions/auth.ts`, `app/api/admin/login/route.ts`, `app/api/google-feed/route.ts`, `app/api/cron/merchant-sync/route.ts`, `lib/admin-auth.ts`, `lib/admin-password.ts`, `lib/admin-session-core.ts`, `lib/admin-rate-limit.ts`, `lib/google-auth.ts`, `lib/google-oauth-redis-cache.ts`, `lib/indexnow.ts`, `lib/merchant-sync-runner.ts`, `lib/payment-access.ts`, `lib/r2.ts`, `lib/shipping.ts`, `lib/supabase.ts`, `lib/supabase-admin.ts`, `middleware.ts`, `supabase/functions/send-push/index.ts` | **Referência legítima a env var** (nenhum valor secreto embutido) |
| Configuração & Build | `wrangler.jsonc`, `next.config.ts`, `scripts/build.cjs`, `.env.example`, `.dev.vars.example` | **Configuração segura** (`wrangler.jsonc` possui apenas `vars` públicas; `build.cjs` filtra estritamente `NEXT_PUBLIC_*`) |
| CI & Scripts | `.github/workflows/ci.yml`, `scripts/compress-r2-images.mjs`, `scripts/submit-indexnow.mjs`, `scripts/verify-alpha3.mjs` | **Placeholders de CI / leitura via `process.env`** |
| Documentação & Testes | `DOCUMENTACAO.md`, `docs/*`, `tests/*`, `supabase/migrations/20261130120000_security_hotfix_1_0.sql` | **Placeholders / fixtures fictícias / comentários** |

### 3.2 Auditoria Sanitizada do Histórico Git (366 Commits)

| Commit | Data | Arquivo | Tipo de Credencial | Classificação | Gravidade |
| --- | --- | --- | --- | --- | --- |
| `d58ffa7` | `2026-11-17` | `wrangler.jsonc` | `ADMIN_PASSWORD`, `SUPABASE_SERVICE_ROLE_KEY`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `SUPERFRETE_TOKEN` | **Valor real exposto no histórico Git** (removido em `ff7c01c`) | **Crítica** |
| `84fca2a`, `a467bb6` | `2026-03-18`, `2026-03-20` | `app/api/shipping/route.ts` | JWT `SUPERFRETE_TOKEN` | **Valor real exposto no histórico Git** (removido posteriormente) | **Alta** |
| `db1938b` | `2026-08-20` | `scripts/migrate-images.mjs` | JWT `service_role` do projeto legado `tsilaaurmpahookyanbe` | **Valor real exposto no histórico Git** (substituído por `OLD_SUPABASE_SERVICE_KEY`) | **Alta (legado)** |
| `e3c9489`, `ff7c01c` | `2026-10-17`, `2026-11-29` | `wrangler.jsonc` | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Chave pública `anon` | Informativo |
| `620dbb7` | `2026-10-31` | `DOCUMENTACAO.md` | Exemplos de `.env` (`sua_chave...`, `seu_token...`) | Placeholders ilustrativos | Nenhum risco |
| `571efcd` | `2026-12-01` | `lib/google-auth.ts`, `tests/merchant-3-*.test.mts` | Regex `-----BEGIN PRIVATE KEY-----` / fixture de teste | Falso positivo de parser PEM / fixture sintética | Nenhum risco |
| `119da80`..`a148fb5` | `2026-03`..`2026-11` | `supabase/.temp/*`, `components/*`, `lib/site-config.ts`, `next.config.ts` | Referência de URL pública do projeto legado `tsilaaurmpahookyanbe` | URL sem segredo (Storage legado desativado) | Baixa |

> **Nota sobre reescrita de histórico Git:** Nenhuma reescrita de histórico (`git filter-repo` / `force push`) foi executada. A mitigação primária obrigatória é a **rotação completa de todas as credenciais expostas**, tornando inócuos os valores antigos presentes em `d58ffa7`, `84fca2a`, `a467bb6` e `db1938b`. Caso o repositório seja público ou venha a ser compartilhado, recomenda-se posteriormente avaliar limpeza de histórico em janela específica aprovada pelo proprietário.

---

## 4. Compatibilidade OpenNext / Cloudflare Workers & GitHub Actions

1. **Compatibilidade de Secrets com OpenNext (`@opennextjs/cloudflare` 1.20.x):**
   - `npx wrangler secret put <NOME>` injeta segredos criptografados diretamente no ambiente runtime do Worker (`process.env.*` via `nodejs_compat` e `populateProcessEnv`), sem passar pelo bundler Next.js nem pelo Git.
2. **Persistência entre Deployments (`keep_vars: true`):**
   - [wrangler.jsonc](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/wrangler.jsonc) mantém `"keep_vars": true`, preservando Secrets e variáveis cadastradas no painel Cloudflare entre deploys subsequentes via `npm run deploy` / `npx wrangler deploy`.
3. **Bindings Preservados:**
   - `ASSETS` (`.open-next/assets`), `IMAGES`, `WORKER_SELF_REFERENCE` (`gringa-style-loja`) e `NEXT_INC_CACHE_R2_BUCKET` (`temp-app-opennext-cache`) permanecem intactos.
4. **Prevenção de Incorporação no Build & Bundle Cliente:**
   - [scripts/build.cjs](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/build.cjs) foi endurecido para ler de `wrangler.jsonc` **apenas** chaves com prefixo `NEXT_PUBLIC_`.
   - Auditoria automatizada nos artefatos `.open-next/assets`, `.open-next/server-functions` e `.open-next/middleware` garante **0 ocorrências** de qualquer valor sensível de `.env.local` no bundle final.
5. **Compatibilidade com GitHub Actions:**
   - [.github/workflows/ci.yml](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/.github/workflows/ci.yml) usa somente valores `ci-placeholder-*` e `https://example.supabase.co`, não realiza deploy automático e funciona normalmente sem Secrets reais no GitHub.
