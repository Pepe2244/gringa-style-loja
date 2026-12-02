# Política de Backups em Camadas, Retenção e Inventário R2

## 1. Arquitetura de Backup em 6 Camadas (Custo Mínimo)

| Camada | Escopo | Armazenamento Seguro | Regra de Segurança |
|---|---|---|---|
| **1. PostgreSQL** | Dump custom (`-Fc`) + dump schema-only (`--schema=public`) | Cópia local criptografada + cópia off-site secundária (fora do mesmo disco físico!) | Nunca publicar dumps no Git/ZIP (contêm PII e tokens históricos) |
| **2. Histórico SQL** | `supabase_migrations.schema_migrations` (`migration_history_original.csv`) | Cofre offline do proprietário | Preservar CSV original + diretório `supabase/migration-archive/` |
| **3. Schema Referência** | `gringa_alpha3_schema_reference.sql` + `supabase/baseline-candidates/alpha3_baseline_candidate.sql` | Git (somente baseline sanitizada) + pasta segura offline | Zero dados reais, zero credenciais |
| **4. Cloudflare R2** | Imagens comerciais do catálogo (`pub-564d2f4b7a4d46f0a354513cc782519c.r2.dev`) | Inventário JSON + cópia periódica em diretório local criptografado / bucket secundário | Manter bucket de produção intacto |
| **5. Configurações Plataforma** | Lista de nomes de secrets Cloudflare, bindings R2, DNS, `wrangler.jsonc` (`keep_vars: true`), Edge Functions (`send-push`) | Documentação Markdown em Git | Somente nomes de variáveis — zero valores secretos |
| **6. Google Cloud / Merchant** | ID da conta Merchant, modo `xml_primary_api_readonly`, políticas manuais | Banco + runbooks Git | Credenciais Service Account apenas em Cloudflare Secrets |

> **Alerta de risco já identificado:** backups antigos do PostgreSQL que ainda residam apenas no mesmo disco físico e contenham PII ou tokens antigos devem ser movidos/copiados para armazenamento criptografado secundário e submetidos à janela de retenção definida manualmente pelo proprietário (nunca excluir automaticamente sem confirmação).

## 2. Procedimento de Inventário, Manifesto e Backup do Cloudflare R2 (Somente Leitura / Simulado)
Sem tocar no R2 de produção neste gate, o procedimento padrão com AWS CLI S3-compatible ou script R2 read-only utiliza:
1. **Listagem e contagem (`ListObjectsV2`)**: obter `Key`, `Size` e `ETag` de cada objeto do bucket comercial (ex.: `gringa-style-loja`).
2. **Manifesto de integridade**: gravar `r2-manifest-YYYY-MM-DD.json` com `total_objects`, `total_bytes` e SHA-256/`ETag` por arquivo.
3. **Sincronização off-site incremental (read-only da origem)**: espelhar novos objetos para mídia local offline/criptografada (`--size-only` ou comparação por `ETag`) minimizando chamadas Class B e mantendo custo próximo de zero (`free tier` R2: 10 GB armazenamento / 10M Class B read ops/mês sem cobrança de egress).
4. **Recuperação**: em caso de perda de objeto, restaurar do manifesto local verificando `ETag`/SHA-256 sem sobrescrever `NEXT_PUBLIC_R2_PUBLIC_URL`.
