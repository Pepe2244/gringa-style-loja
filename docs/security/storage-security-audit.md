# Auditoria de Segurança do Supabase Storage — Gringa Style (Security Hotfix 1.2 Revisado)

## 1. Sumário da Descoberta e Contenção Prévia
Na auditoria sobre o snapshot real de produção (`gringa_recovery`, derivado de `gringa_pos_alpha3_pre_alpha4_2026-12-02_072346.dump`), confirmou-se que os quatro buckets do Supabase Storage legado (`Banners-campanhas`, `gringa-style-produtos`, `imagens-premios`, `imagens-rifas`) possuíam **23 políticas RLS permissivas** em `storage.objects`, além de grants diretos concedidos pela role `postgres` (incluindo `TRUNCATE`, `REFERENCES`, `TRIGGER`, `MAINTAIN`) para `PUBLIC`, `anon` e `authenticated`.

Em produção, o proprietário já removeu as fotografias pessoais antigas e definiu `public = false` nos 4 buckets (mantendo os 10 registros técnicos/placeholders originais no snapshot). Entretanto, a privatização do flag `public` **não neutraliza políticas RLS permissivas nem o privilégio `TRUNCATE`**.

## 2. Inventário Completo das 23 Políticas Legadas Removidas Explicitamente (H03)
- `{authenticated}` `ALL`: `"Autenticados gerenciam arquivos"`
- `{public}` `ALL`: `"Public Access"`
- `{public}` `SELECT`: `"Leitura publica de imagens"`
- `{anon,authenticated}` (`true` irrestrito!): `"Noem 1vp4it5_0"` (`SELECT`), `"Noem 1vp4it5_1"` (`INSERT`), `"Noem 1vp4it5_2"` (`UPDATE`), `"Noem 1vp4it5_3"` (`DELETE`)
- `{anon}` JPG em 4 buckets (`SELECT`/`INSERT`/`UPDATE`/`DELETE`):
  - `1vp4it5_{0,1,2,3}` (`gringa-style-produtos`)
  - `1y3y6s_{0,1,2,3}` (`imagens-rifas`)
  - `1ynw186_{0,1,2,3}` (`imagens-premios`)
  - `jautae_{0,1,2,3}` (`Banners-campanhas`)

Qualquer política adicional fora dessa lista de 23 nomes aciona `RAISE EXCEPTION` (`H03`) e aborta a transação para revisão humana antes de qualquer alteração persistir.

## 3. Matriz de Permissões ACL e RLS (Antes vs Depois)

| Camada / Operação | `anon` (Antes → Depois) | `authenticated` comum (Antes → Depois) | `service_role` (Antes → Depois) |
|---|---|---|---|
| Listagem privada (`storage.objects` / API `list`) | Permitida (`Noem`/pública) → **NEGADA (`[]` sob RLS deny)** | Permitida → **NEGADA (`[]` sob RLS deny)** | Permitida (`rolbypassrls`) → **PERMITIDA (`200`)** |
| Download privado (`GET /storage/v1/object/...`) | Permitido → **NEGADO (`400/404` RLS/NotFound)** | Permitido → **NEGADO (`400/404` RLS/NotFound)** | Permitido → **PERMITIDO (`200`)** |
| Upload / Upsert (`POST`) | Permitido (`Noem 1vp4it5_1` `true`) → **NEGADO (`400/403` RLS)** | Permitido → **NEGADO (`400/403` RLS)** | Permitido → **PERMITIDO (`200`)** |
| Update (`PUT`) | Permitido (`Noem 1vp4it5_2` `true`) → **NEGADO (`400/403` RLS)** | Permitido → **NEGADO (`400/403` RLS)** | Permitido → **PERMITIDO (`200`)** |
| Delete (`DELETE`) | Permitido (`Noem 1vp4it5_3` `true`) → **NEGADO (`0` removidos / `400/403/404`)** | Permitido → **NEGADO (`0` removidos / `400/403/404`)** | Permitido → **PERMITIDO (`200`)** |
| Administração de buckets (`storage.buckets` `PUT`/`DELETE`) | ACL exposta por `postgres` → **NEGADA (`400/403` RLS, bucket vazio testado)** | ACL exposta por `postgres` → **NEGADA (`400/403` RLS, bucket vazio testado)** | Permitida → **PERMITIDA (`200`)** |
| `TRUNCATE`/`REFERENCES`/`TRIGGER`/`MAINTAIN` | Concedido por `postgres` (ignora RLS!) → **REVOGADO (`false` em `has_table_privilege` e `42501`)** | Concedido por `postgres` (ignora RLS!) → **REVOGADO (`false` em `has_table_privilege` e `42501`)** | Autorizado apenas em contexto administrativo |

### Limitação Documentada do Ambiente Gerenciado Supabase (Validada por `H01`)
No PostgreSQL gerenciado do Supabase (`gringa_recovery` e stack CLI local), o proprietário de `storage.objects` e `storage.buckets` é `supabase_storage_admin`. A role `postgres` não é membro de `supabase_storage_admin` (`pg_has_role = false`), porém opera via `supautils`:
1. `postgres` **consegue** remover todas as 23 políticas em `storage.objects`, ativar/confirmar `RLS` e revogar `TRUNCATE, REFERENCES, TRIGGER, MAINTAIN`, além de todos os grants `SELECT/INSERT/UPDATE/DELETE` concedidos originalmente por `postgres` e default privileges `FOR ROLE postgres IN SCHEMA storage`.
2. A baseline interna mantida pelo próprio dono `supabase_storage_admin` (`arwd/supabase_storage_admin` em `relacl`) permanece bloqueada efetivamente pelo **RLS deny-by-default** (`relrowsecurity = true` + `0` policies para `PUBLIC`/`anon`/`authenticated`). A validação `H01` usa `has_table_privilege`, `has_any_column_privilege`, `aclexplode(relacl/attacl)` e `pg_has_role` para garantir que nenhum grant residual fora da baseline do owner `supabase_storage_admin`, nenhum grant de coluna, nenhum `TRUNCATE/REFERENCES/TRIGGER/MAINTAIN` e nenhuma herança de role privilegiada persistam antes do `COMMIT`.

## 4. Evidência dos Testes Isolados (`scripts/verify-hotfix-1-2.mjs` — `12/12 PASS`)
- **Testes negativos da migration (`H02`, `H03`, `H01`):** comprovado rollback integral ao encontrar bucket `public = true`, política adicional inesperada `"Unexpected Legit Policy Review"` e herança `pg_read_all_data -> anon`.
- **Testes de ciclo DB em clones isolados (`gringa_recovery` Alpha.3 e `gringa_alpha4_test` Alpha.4):** idempotência `2x`, `10` objetos preservados, testes SQL reais (`anon`/`authenticated`/`service_role`), cadeia `Alpha.3 -> Hotfix 1.2 -> Alpha.4` e `Alpha.4 -> Hotfix 1.2 -> Rollback seguro -> Reaplicação` com `5/5` hashes comerciais intactos.
- **Testes HTTP reais em stack Supabase local 100% descartável (`57321/57322`, `T01`/`T02`):**
  - Diferenciação verificada entre falha de autenticação JWT (`400/403` `signature verification failed`), erro de rota (`404`), erro de payload JSON (`400`) e negação real de autorização RLS (rejeitando qualquer `5xx` ou `409 ResourceNotEmpty` por meio de bucket vazio dedicado).
  - Arquivo sentinela `private/smoke.txt` confirmado antes dos ataques e verificado byte-a-byte via SHA-256 após todas as tentativas não autorizadas de `anon` e `authenticated`, seguido do ciclo positivo completo via `service_role`.

## 5. Auditoria de Dependências de Storage nos Dados Comerciais (`gringa_recovery`)
- **Cloudflare R2 (`pub-564d2f4b7a4d46f0a354513cc782519c.r2.dev`)**: fonte ativa principal das imagens comerciais (`22/22` produtos com `media_urls`, `34/34` `b2b_assets`).
- **Projeto atual (`evgabdhvekmdhfvzteow.supabase.co/storage`)**: **0 referências ativas** nas 10 colunas de mídia auditadas em `produtos`, `campanhas`, `rifas`, `premios`, `galeria_b2b` e `b2b_assets`.
- **Resíduos legados neutralizados no app**: `2` registros em `produtos.imagens` (`lijsjlkgydlszdhmsppt.supabase.co`, com `media_urls` R2 presentes) e referências antigas de `tsilaaurmpahookyanbe.supabase.co` já tratadas por `isLegacyDeadStorageUrl` ([`lib/site-config.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/site-config.ts)) e `getProxiedImageUrl` ([`utils/imageUrl.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/utils/imageUrl.ts)).
