# Relatório de Auditoria de Segredos e Artefatos de Build (`S01`, `S02`, `S03`)

## 1. Melhorias Implementadas em [`scripts/audit-open-next-secrets.mjs`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/audit-open-next-secrets.mjs)
- **S01 — Cobertura literal em arquivos binários (`.open-next/` e `--zip`):**
  - `scanBufferForLiteralSecrets` pesquisa todos os literais conhecidos (`UTF-8` e `UTF-16LE` para valores >= 8 caracteres) diretamente nos buffers binários (`.bin`, `.ico`, `.png`, `.wasm`, `.webp`, `.woff2`, payloads `.gz`/`.br` binários e entradas binárias de ZIP).
  - O relatório distingue explicitamente **busca literal (`literalBinaryFilesScanned`)** de **análise de padrões regex (`patternSkippedBinaryFiles`)** e falha de forma fechada (`UNINSPECTABLE_COMPRESSED_FILE` / `UNINSPECTABLE_ZIP_ENTRY`) caso um arquivo compactado ou entrada ZIP criptografada/método não suportado não possa ser inspecionado.
- **S02 — Remoção de isenções amplas em `docs/` e `tests/`:**
  - Removida qualquer isenção genérica por diretório (`tests/`, `docs/`). Todos os arquivos de texto passam pelos padrões `PEM_PRIVATE_KEY`, `SUPABASE_SECRET_KEY`, `GOOGLE_OAUTH_ACCESS_TOKEN` e `SERVICE_ROLE_JWT` via `matchAll`.
  - No modo `--zip`, apenas as **4 ocorrências sintéticas exatas** previamente auditadas (`docs/merchant-3-0-google-cloud-setup.md` -> `EXEMPLO`, `tests/merchant-3-sync-queue.test.mts` -> `SECRET`, `tests/merchant-3-alpha4-stability.test.mts` -> token sintético Alpha.4 e chave sintética `MIIEvQIBADANBg==`) são permitidas; qualquer outra ocorrência no mesmo arquivo ou em outros arquivos de `docs/`/`tests/` dispara falha (`exit 1`).
- **S03 — Lista ampliada de arquivos proibidos em ZIPs:**
  - Normalização de caminhos (`\` -> `/`, remoção de `./`) e correspondência case-insensitive bloqueando `.env*` (exceto `.env.example`), `.dev.vars*` (exceto `.dev.vars.example`), dumps/backups (`*.dump`, `*.dmp`, `*.backup`, `*.bak`, `*.bkp`, `*pg_dump*.sql`, `*gringa_recovery*.sql`, `*pos_alpha*.sql`, `*pre_alpha*.sql`), chaves/keystores (`*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `*.pkcs12`, `*.p8`, `*.ppk`, `*.der`, `id_rsa*`, `id_ed25519*`, `*service-account*.json`), histórico privado (`migration_history_original.csv`, `*migration_history*.csv`, `*schema_migrations*.csv`), bancos locais (`*.db`, `*.sqlite`, `*.sqlite3`, `*.wal`, `*.shm`, `.wrangler/state/**`) e arquivos compactados internos (`*.zip`, `*.tar`, `*.tgz`, `*.gz`, `*.bz2`, `*.xz`, `*.7z`, `*.rar`).

## 2. Resultados Observados (Build Real com Credenciais Sintéticas em Sessão)
Durante `npm run build` + `node scripts/audit-open-next-secrets.mjs --json`:
- **Sanitização pré-auditoria em `.open-next/cloudflare/next-env.mjs`**: `14` chaves privadas removidas; `8` entradas `NEXT_PUBLIC_*` mantidas (`production` e `development`; `test: {}`).
- **Arquivos de texto escaneados (`textFilesScanned`)**: **`2.053`** (`compressedScanned: 0`).
- **Arquivos binários com busca literal (`literalBinaryFilesScanned`)**: **`22`** (extensões `[".bin", ".ico", ".png", ".wasm", ".webp", ".woff2"]`; `patternSkippedBinaryFiles: 22`, `uninspectedFiles: 0`).
- **Segredos verificados**: **`20` valores** sob **`15` chaves distintas**.
- **`leakHits`**: **`0`** (`STATUS: PASS`).
- **`wrangler.jsonc` `vars`**: apenas `NEXT_PUBLIC_*` e `R2_ACCOUNT_ID`.

## 3. Testes Automatizados (`tests/infrastructure-final-gate.test.mts`)
- Testes positivos e negativos verificam:
  - Segredos literais dentro de `.wasm` em `.open-next/` e `.bin` dentro de `--zip` (`exit 1` sem vazar valor);
  - Padrões `SERVICE_ROLE_JWT`, `PEM_PRIVATE_KEY` e `sb_secret_*` não autorizados em `docs/` e `tests/` (`exit 1`), e passagem exclusiva das fixtures sintéticas exatas (`exit 0`);
  - Bloqueio case-insensitive de `Backups\PROD.DUMP`, `db/snap.BACKUP`, `certs/client.PFX`, `certs/trust.P12`, `certs/store.JKS`, `ops/MIGRATION_HISTORY_ORIGINAL.CSV`, `tmp/local.SQLITE3` e `nested/inner.ZIP` (`exit 1`), permitindo `.env.example` (`exit 0`).

## 4. Transparência de Cobertura
- Arquivos binários são cobertos integralmente por **busca literal** (`UTF-8`/`UTF-16LE`) contra todos os valores privados conhecidos; análise heurística de regex (`HIGH_RISK_PATTERN`/`JWT_PATTERN`) continua restrita a payloads textuais/descomprimidos UTF-8.
- Formatos ofuscados fora de texto plano, JWT Base64URL ou PEM (ex.: criptografia customizada ou imagens rasterizadas pixel-encoded) não são decodificados automaticamente.
