# Plano de Rotação e Revogação de Credenciais — Security Hotfix 1.0

> **AVISO IMPORTANTE:** Nenhuma rotação ou revogação foi executada automaticamente. Este documento contém o plano operacional para execução controlada **somente após autorização explícita**.  
> **Atualização Security Hardening 1.1:** Consulte também [security-hardening-1-1-rotation-runbook.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/security-hardening-1-1-rotation-runbook.md) e [security-hardening-1-1-credential-inventory.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/security-hardening-1-1-credential-inventory.md) para a migração de `ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` e `SUPERFRETE_TOKEN` para **Cloudflare Secrets** e auditoria completa do histórico Git.

---

## 1. Inventário de Credenciais Potencialmente Expostas

| Credencial / Segredo | Onde estava exposta | Motivo da Rotação | Onde fica armazenada após rotação |
| --- | --- | --- | --- |
| `superfrete_token` | Coluna `public.configuracoes_site.superfrete_token` (leitura pública `anon/authenticated` via RLS `USING (true)`) | Pôde ser consultada via PostgREST antes do Hotfix 1.0 | Variável de ambiente de servidor `SUPERFRETE_TOKEN` (Cloudflare Workers / `.env` privado) — limpar/anular coluna em `configuracoes_site` após confirmar |
| `correios_usuario` | Coluna `public.configuracoes_site.correios_usuario` (leitura pública `anon/authenticated`) | Exposição via `SELECT *` em `configuracoes_site` | Variável de ambiente de servidor (`CORREIOS_*`) / limpar coluna em `configuracoes_site` |
| `correios_senha` | Coluna `public.configuracoes_site.correios_senha` (leitura pública `anon/authenticated`) | Exposição via `SELECT *` em `configuracoes_site` | Variável de ambiente de servidor (`CORREIOS_*`) / limpar coluna em `configuracoes_site` |
| JWT `service_role` do projeto externo `tsilaaurmpahookyanbe` | Definição do trigger `trigger_push_on_insert` em `public.notificacoes_push_queue` (`schema_producao.sql`) | Credencial privilegiada embutida em texto plano no DDL do trigger | **Não migrar para a loja** — revogar/rotacionar no projeto proprietário `tsilaaurmpahookyanbe` e remover trigger em produção |
| `PUSH_WEBHOOK_SECRET` (novo) | Edge Function `supabase/functions/send-push` | Autenticação dedicada entre webhook/backend da loja e `send-push` | Supabase Edge Function Secrets (`supabase secrets set PUSH_WEBHOOK_SECRET=...`) e servidor Next.js |
| `ADMIN_PASSWORD` / `ADMIN_SESSION_SECRET` | Verificação preventiva (não houve evidência de exposição em banco) | Boa prática caso tenham sido compartilhadas durante diagnóstico; invalida sessões antigas | Secrets do servidor (Cloudflare / Vercel / `.env.local` nunca versionado) |

---

## 2. Sequência Segura de Execução (Zero Downtime)

### Passo 1 — Aplicar o Security Hotfix 1.0 no banco antes de rotacionar
1. Aplicar [20261130120000_security_hotfix_1_0.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/migrations/20261130120000_security_hotfix_1_0.sql) em produção (após aprovação).
2. Confirmar via [security_hotfix_1_0_prod_readonly_audit.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/audits/security_hotfix_1_0_prod_readonly_audit.sql) que `anon` e `authenticated` não leem mais `superfrete_token`, `correios_usuario` e `correios_senha`, e que `trigger_push_on_insert` foi removido.

### Passo 2 — Rotacionar Token SuperFrete
1. Acessar o painel SuperFrete da loja e gerar um **novo token de API** (mantendo o antigo ativo por alguns minutos se o painel permitir, ou em janela de baixo tráfego; `lib/shipping.ts` possui fallback regional automático caso haja indisponibilidade momentânea).
2. Atualizar a secret `SUPERFRETE_TOKEN` no ambiente de produção da aplicação (Cloudflare Workers / OpenNext secrets).
3. Testar `POST /api/shipping` com um CEP válido e confirmar retorno com `is_estimate: false`.
4. Revogar o token antigo no painel SuperFrete.
5. Opcionalmente, após validação, limpar os valores legados em banco (`UPDATE public.configuracoes_site SET superfrete_token = NULL;` via janela autorizada) para não manter segredos dormentes no banco.

### Passo 3 — Rotacionar Credenciais dos Correios
1. Verificar no painel Meu Correios / IdCorreios se a integração internacional atual utiliza `CORREIOS_TOKEN` / `CORREIOS_CARTAO` (observação: `lib/shipping.ts` já utiliza `process.env.CORREIOS_TOKEN` e `process.env.CORREIOS_CARTAO`, e não as colunas legadas `correios_usuario` / `correios_senha`).
2. Alterar a senha da conta/usuário dos Correios (`correios_usuario` / `correios_senha`) e regenerar qualquer chave/token vinculado a essa conta no portal Correios.
3. Atualizar as variáveis `CORREIOS_TOKEN` / `CORREIOS_CARTAO` no ambiente de produção da aplicação, se aplicável.
4. Após confirmar que nada depende das colunas legadas, zerar `correios_usuario = NULL, correios_senha = NULL` em `public.configuracoes_site` em janela autorizada.

### Passo 4 — Revogar / Rotacionar JWT Legado do Projeto `tsilaaurmpahookyanbe`
1. Confirmar com o proprietário do projeto Supabase externo `tsilaaurmpahookyanbe` se ele ainda é utilizado por algum sistema.
2. Caso o projeto ainda esteja ativo, rotacionar a **JWT Secret / `service_role` key** no painel do projeto `tsilaaurmpahookyanbe` (o que invalida imediatamente o JWT antigo exposto no trigger).
3. Caso seja um projeto antigo desativado da própria loja, desabilitar/arquivar a Edge Function `send-push` antiga ou pausar o projeto legado.
4. No projeto Supabase atual da Gringa Style, configurar `PUSH_WEBHOOK_SECRET` e as chaves VAPID (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`) via `supabase secrets set` e implantar a Edge Function [supabase/functions/send-push/index.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/functions/send-push/index.ts).

### Passo 5 — Rotação Preventiva de Sessão Admin (Recomendado)
1. Gerar novo `ADMIN_SESSION_SECRET` criptograficamente aleatório (32+ bytes em hex/base64url) nas variáveis de produção.
2. Atualizar e validar login administrativo em `/admin`.

---

## 3. Checklist de Verificação Pós-Rotação
- [ ] `GET /rest/v1/configuracoes_site?select=superfrete_token` com `anon` retorna erro de permissão (`42501` / `401`).
- [ ] Cotação de frete nacional (`POST /api/shipping`) funciona com o novo `SUPERFRETE_TOKEN`.
- [ ] Cotação internacional (se habilitada) funciona com as credenciais atualizadas dos Correios.
- [ ] Disparo Web Push de teste funciona apenas com `x-webhook-secret` ou `service_role` do projeto atual; chamadas sem auth retornam `401`.
- [ ] JWT antigo de `tsilaaurmpahookyanbe` retorna `401 Invalid JWT` no projeto proprietário.
