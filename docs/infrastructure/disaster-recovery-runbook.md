# Runbook — Recuperação de Desastres (Disaster Recovery)

## 1. Princípio de Recuperação Segura (Cenário E)
Ao restaurar o sistema a partir de um backup antigo (`pg_dump` pré-Hotfix 1.2 ou pré-Alpha.4) em um incidente:
- **Nunca** deixar o ambiente restaurado exposto com políticas antigas do Storage, buckets públicos, credenciais antigas em código/tabela ou triggers externos legados.

## 2. Sequência de Restauração Isolada e Endurecimento
1. **Provisionar banco/projeto alvo isolado** (sem DNS de produção apontando antes do endurecimento).
2. **Restaurar dump estrutural + dados comerciais válidos** (`gringa_pos_alpha3_pre_alpha4_...`).
3. **Executar imediatamente na sequência (com rede/aplicação travada):**
   - `supabase/migrations/20261130120000_security_hotfix_1_0.sql` (apenas se dump for anterior ao Hotfix 1.0 — já embutido em dumps Alpha.3!).
   - `supabase/migrations/20261207000000_security_hotfix_1_2_storage.sql` (privatiza os 4 buckets e elimina as 23 políticas inseguras + `TRUNCATE`).
   - `supabase/migrations/20261206000000_merchant_3_0_alpha4_stability.sql` (aplica kill switches e travas transacionais).
4. **Garantias explícitas após recuperação:**
   - `UPDATE public.merchant_integrations SET enabled = false;` (nenhuma sincronização automática dispara no boot).
   - `SELECT pubname, tablename FROM pg_publication_tables WHERE pubname = 'supabase_realtime';` (confirmar apenas `public.rifas`).
   - Confirmar que objetos no Cloudflare R2 permanecem intactos e nenhuma fotografia pessoal removida foi reintroduzida.
   - Rotacionar todas as credenciais privadas (`wrangler secret put`) seguindo [credential-revocation-runbook.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/security/credential-revocation-runbook.md).
5. **Revalidar** com [scripts/verify-baseline.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/verify-baseline.sql) e [scripts/verify-security-hotfix-1-2.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/verify-security-hotfix-1-2.sql).
