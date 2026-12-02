# Plano Seguro de Revogação e Rotação de Credenciais (Revisado — Bloco E)

> **REGRA CRÍTICA:** Nenhuma credencial foi rotacionada ou revogada pelos agentes nesta revisão. Toda ação pendente abaixo deve ser executada exclusivamente pelo proprietário, na ordem documentada, evitando indisponibilidade nas Edge Functions, pagamentos ou integrações.

## 1. Estado Real Atual das Credenciais (Inventário Consolidado)

| Credencial | Estado Atual Conhecido | Dependências Críticas | Ação Pendente / Cuidados Operacionais |
|---|---|---|---|
| `ADMIN_PASSWORD` | **Substituída** (já atualizada) | `/api/admin/login` | **Nenhuma recriação necessária**; apenas confirmar que valor antigo não permanece em `.env*` locais |
| `ADMIN_SESSION_SECRET` | **Configurado** (já atualizado) | Middleware / cookies HMAC v2 (`/admin`) | **Nenhuma recriação necessária** |
| `PAYMENT_ACCESS_SECRET` | **Configurado** (já atualizado) | [`lib/payment-access.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/payment-access.ts) (HMAC tokens de `/pagamento`) | **Nenhuma recriação necessária** *(nota operacional: trocar novamente no futuro invalida links `/pagamento?order=...&token=...` pendentes)* |
| `R2_ACCESS_KEY_ID` e `R2_SECRET_ACCESS_KEY` | **Novas credenciais configuradas e testadas** | `/api/upload` (escrita de imagens comerciais no R2) | **Revogação pendente na origem:** confirmar se os tokens R2 antigos já foram revogados no painel Cloudflare R2 antes de encerrar |
| `SUPABASE_SERVICE_ROLE_KEY` (Secret Key `sb_secret_...` no Worker) | **Nova Supabase Secret Key configurada e testada** | Cloudflare Worker (`/api/*`, Server Actions, RPCs admin) | **Revogação pendente na origem:** confirmar revogação de eventuais secret keys antigas no painel Supabase; **não** confundir com env gerenciada da Edge Function |
| `SUPERFRETE_TOKEN` | **Renovação PENDENTE** | `/api/shipping` (cotação automática) | Gerar novo token no SuperFrete, atualizar via `wrangler secret put SUPERFRETE_TOKEN`, validar `/api/shipping` e revogar token antigo |
| Legacy JWT `service_role` (Supabase Legacy API Keys) | **Ativa / exige procedimento específico antes de desativar** | Edge Function [`send-push`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/functions/send-push/index.ts) (`verify_jwt = true` em [`supabase/config.toml`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/config.toml)), eventuais Webhooks / scripts externos | **Executar Plano Específico da Seção 3** antes de desativar *Legacy API Keys* no painel Supabase |
| `JWT_SECRET` (Supabase Auth) | **NÃO rotacionar indiscriminadamente** | Autenticação Supabase + `NEXT_PUBLIC_SUPABASE_ANON_KEY` + `verify_jwt` | Invalidaria imediatamente a `ANON_KEY` pública e tokens ativos; não alterar sem janela dedicada e redeploy |
| `PUSH_WEBHOOK_SECRET` & `VAPID_*` | Configurados apenas quando push estiver ativo | Fila `notificacoes_push_queue` -> Edge Function `send-push` | Essencial para substituir JWT legada na autenticação da `send-push` |
| `CRON_SECRET` / `GOOGLE_SERVICE_ACCOUNT_JSON` / `GA4_MP_API_SECRET` / `GEMINI_API_KEY` | Ativação posterior controlada | Merchant 3.0 (`MERCHANT_3_ALPHA_ENABLED`) / GA4 / Gemini | Cadastrar apenas quando habilitar as respectivas integrações |

---

## 2. Separação Cloudflare Worker Secrets × Edge Function Secrets & Versionamento Wrangler

1. **Worker Cloudflare (`SUPABASE_SERVICE_ROLE_KEY`) ≠ Edge Functions Supabase (`SUPABASE_*`):**
   - No **Cloudflare Worker**, `SUPABASE_SERVICE_ROLE_KEY` é um secret gerenciado pelo usuário via Wrangler e recebe a nova **Supabase Secret Key** (`sb_secret_...`).
   - Nas **Supabase Edge Functions** (como `send-push`), as variáveis `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` e `SUPABASE_DB_URL` são **injetadas e gerenciadas automaticamente pela plataforma Supabase** (o CLI bloqueia alterações manuais com prefixo `SUPABASE_` via `supabase secrets set`). Nunca tente sobrescrever `SUPABASE_SERVICE_ROLE_KEY` dentro das Edge Functions nem confunda a `sb_secret_...` do Worker com o runtime interno da Edge Function.
2. **Impacto de versionamento ao executar `wrangler secret put`:**
   - Cada execução individual de `npx wrangler secret put <NOME>` cria e publica **imediatamente uma nova versão ativa do Worker** combinando o código atualmente implantado com o novo conjunto de secrets.
   - Antes de atualizar `SUPERFRETE_TOKEN` (ou múltiplos secrets), verificar a versão publicada atual com `npx wrangler deployments list`, executar alterações dentro de uma janela única e, quando atualizar mais de um secret simultaneamente, preferir `npx wrangler secret bulk` (arquivo temporário JSON removido com segurança imediatamente após o uso, nunca salvo no Git) para evitar múltiplas versões intermediárias desnecessárias.

---

## 3. Plano Específico para `send-push` e `verify_jwt` Antes da Desativação das Chaves JWT Legadas

**Diagnóstico verificado no código e configuração:**
- [`supabase/config.toml`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/config.toml) define `[functions.send-push]` com `verify_jwt = true`.
- [`supabase/functions/send-push/index.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/functions/send-push/index.ts) aceita autenticação via:
  1. `Authorization: Bearer <token>` comparado em tempo constante contra `Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')`; **ou**
  2. Header `x-webhook-secret` comparado em tempo constante contra `Deno.env.get('PUSH_WEBHOOK_SECRET')`.
- **Por que isso exige ação prévia:** quando `verify_jwt = true`, o gateway do Supabase exige um JWT assinado válido antes mesmo de a requisição alcançar `index.ts`. Uma `sb_secret_...` não é JWT e é rejeitada no gateway; e desativar *Legacy API Keys* enquanto webhooks/chamadores ainda dependem da JWT `service_role` legada quebrará o disparo de `send-push`.

**Sequência obrigatória antes de desativar as chaves JWT legadas:**
1. **Auditar chamadores existentes** no painel Supabase (*Database → Webhooks*, cron jobs `pg_net`, ou chamadas externas) verificando se há algum gatilho apontando para `/functions/v1/send-push` com `Authorization: Bearer <legacy-jwt>`.
2. **Provisionar `PUSH_WEBHOOK_SECRET` forte** (32+ bytes aleatórios) nas secrets da Edge Function (`npx supabase secrets set PUSH_WEBHOOK_SECRET=...`) e no Cloudflare Worker caso a loja chame a Edge Function diretamente.
3. **Atualizar chamadores para `x-webhook-secret`:** configurar qualquer webhook/chamador autorizado de `send-push` para enviar `x-webhook-secret: <PUSH_WEBHOOK_SECRET>` em vez da JWT legada `service_role`.
4. **Alinhar `verify_jwt` em deploy controlado:**
   - Caso não haja chamador usando JWT de usuário/assimétrica suportada no gateway, alterar `verify_jwt = false` em `supabase/config.toml` para `[functions.send-push]` e publicar via `npx supabase functions deploy send-push --no-verify-jwt`, mantendo a verificação `constantTimeEqual` obrigatória de `x-webhook-secret` dentro de `index.ts` (que retorna `401` para qualquer requisição não autorizada).
   - Alternativamente, se optar por manter `verify_jwt = true`, migrar o chamador para o esquema de chaves de assinatura JWT assimétricas suportado pelo projeto antes de desligar as chaves legadas.
5. **Validar em teste controlado:**
   - Chamada sem `x-webhook-secret` válido -> deve retornar `HTTP 401` (`Não autorizado.`).
   - Chamada autorizada com `x-webhook-secret` válido -> deve retornar `HTTP 200`.
6. **Somente então** desativar as *Legacy API Keys* (JWT `service_role` legada) no painel Supabase.

---

## 4. Sequência Resumida das Ações Pendentes (Execução Humana)

1. **Comprovar/concluir revogação das chaves antigas já substituídas:**
   - Confirmar no painel Cloudflare R2 que o par de chaves antigo (`R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` anterior) está efetivamente revogado/excluído.
   - Confirmar no painel Supabase que nenhuma secret key antiga não utilizada permanece ativa, mantendo o Worker validado com a nova `sb_secret_...`.
2. **Renovar `SUPERFRETE_TOKEN`:**
   - Gerar novo token no painel SuperFrete -> atualizar via `npx wrangler secret put SUPERFRETE_TOKEN` (consciente de que gera nova versão do Worker) -> testar cotação em `/api/shipping` -> revogar o token antigo no SuperFrete.
3. **Executar o plano `send-push` / `verify_jwt` (Seção 3)** e validar que nenhum fluxo depende da JWT `service_role` legada antes de desativá-la.
