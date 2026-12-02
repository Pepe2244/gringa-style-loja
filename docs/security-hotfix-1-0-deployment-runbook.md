# Runbook de Implantação Controlada — Security Hotfix 1.0 (Production Release Candidate)

> **Projeto Supabase Produção:** `evgabdhvekmdhfvzteow` (PostgreSQL `17.6`)  
> **Worker Cloudflare:** `gringa-style-loja` (`wrangler.jsonc`)  
> **Atualização Security Hardening 1.1:** Antes de executar este runbook, conclua o cadastro de Cloudflare Secrets e a rotação imediata de `ADMIN_PASSWORD` conforme [security-hardening-1-1-rotation-runbook.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/security-hardening-1-1-rotation-runbook.md) e siga o portão consolidado em [security-hardening-1-1-production-gate.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/security-hardening-1-1-production-gate.md).  
> **Regra de Segurança:** Nunca armazene senhas, tokens `service_role` ou JWTs reais em arquivos versionados, logs ou terminais compartilhados. Use apenas variáveis de sessão temporárias no PowerShell.

---

## 1. Ordem Exata de Implantação (Zero Downtime)

A ordem correta depende do commit atualmente ativo no Cloudflare Workers (`gringa-style-loja`):

- **Caso Padrão (build ativo em produção é `>= 811445b`, que já utiliza projeção explícita de colunas públicas em `produtos`):**
  1. **Etapa 1:** Verificações pré-implantação (somente leitura) + confirmação do commit ativo na Cloudflare.
  2. **Etapa 2:** Backup completo fresco do banco de produção + verificação de hash SHA-256.
  3. **Etapa 3:** Aplicação controlada da migração [20261130120000_security_hotfix_1_0.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/migrations/20261130120000_security_hotfix_1_0.sql) (transação única).
  4. **Etapa 4:** Verificações pós-SQL imediatas (auditoria read-only + contagem preservada + testes PostgREST).
  5. **Etapa 5:** Deploy controlado do código atualizado da aplicação (`HEAD` / correções do Hotfix 1.0) no Cloudflare Workers.
  6. **Etapa 6:** Smoke tests funcionais e de segurança em produção.

- **Exceção Crítica (se o build ativo em produção for anterior a `811445b`):**
  - Se o Worker ativo ainda executar `supabase.from('produtos').select('*')` com a chave `anon`, **inverta a ordem**: execute **Etapa 2 (Backup)** -> **Etapa 5 (Deploy do código `HEAD`)** -> **Etapa 3 (SQL do Hotfix 1.0)** -> **Etapa 4 & 6**. O código `HEAD` é totalmente retrocompatível com o banco pré-Hotfix graças ao fallback automático de `configuracoes_site_publica` -> `configuracoes_site` em [campaign-service.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/campaign-service.ts).

---

## 2. Etapa 1 — Verificações Pré-Implantação (Somente Leitura)

### 2.1 Confirmar deploy ativo na Cloudflare e saúde atual da loja

```powershell
# 1. Confirmar último deploy publicado no Cloudflare Workers (verifique se o código ativo eh >= 811445b)
npx wrangler deployments list --name gringa-style-loja

# 2. Smoke check HTTP dos endpoints públicos atuais antes de qualquer alteração
$SiteUrl = "https://gringastylebr.com.br"
foreach ($path in @("/", "/loja", "/rifa", "/acompanhar-rifa", "/gs-servicos-industriais", "/api/google-feed", "/sitemap.xml")) {
    $resp = Invoke-WebRequest -Uri "$SiteUrl$path" -UseBasicParsing -TimeoutSec 20
    Write-Host "$path -> HTTP $($resp.StatusCode)"
}
```

### 2.2 Definir credenciais temporárias na sessão PowerShell (nunca salvar em disco)

```powershell
# Cole a connection string direta / pooler administrativo de PRODUCAO somente em memoria nesta sessao
$env:PROD_DB_URL = Read-Host "Cole a URI PostgreSQL administrativa de producao (psql)"
$env:PROD_SUPABASE_URL = "https://evgabdhvekmdhfvzteow.supabase.co"
$env:PROD_ANON_KEY = Read-Host "Cole a chave publica ANON de producao"
```

### 2.3 Auditoria read-only pré-hotfix + contagem de linha base

```powershell
# 1. Executar auditoria read-only oficial antes da migracao e salvar relatorio local (fora do repo Git)
$Timestamp = Get-Date -Format "yyyyMMdd_HHmmss"
$WorkDir = Join-Path $HOME "gringa-hotfix-ops-$Timestamp"
New-Item -ItemType Directory -Path $WorkDir -Force | Out-Null

psql "$env:PROD_DB_URL" -v ON_ERROR_STOP=1 -f "supabase/audits/security_hotfix_1_0_prod_readonly_audit.sql" `
    | Out-File -FilePath (Join-Path $WorkDir "audit_pre_hotfix.txt") -Encoding utf8

# 2. Capturar contagens baseline obrigatorias (notificacoes = 30, inscricoes = 4, catalogo, rifas, pedidos)
psql "$env:PROD_DB_URL" -v ON_ERROR_STOP=1 -c @"
SELECT
    (SELECT count(*) FROM public.notificacoes_push_queue) AS notif_total,
    (SELECT count(*) FROM public.notificacoes_push_queue WHERE status = 'aprovado') AS notif_aprovado,
    (SELECT count(*) FROM public.notificacoes_push_queue WHERE status = 'enviando') AS notif_enviando,
    (SELECT count(*) FROM public.push_subscriptions) AS push_subs_total,
    (SELECT count(*) FROM public.produtos) AS produtos_total,
    (SELECT count(*) FROM public.rifas) AS rifas_total,
    (SELECT count(*) FROM public.participantes_rifa) AS participantes_total,
    (SELECT count(*) FROM public.pedidos) AS pedidos_total,
    (SELECT count(*) FROM public.cupons) AS cupons_total;
"@ | Tee-Object -FilePath (Join-Path $WorkDir "baseline_counts.txt")
```

---

## 3. Etapa 2 — Novo Backup Obrigatório Antes da Implantação

> **Regra:** Não avance para a Etapa 3 sem um backup novo gerado imediatamente antes da janela e validado por hash. Se disponível no plano Supabase, também gere/confirme o **Manual Backup / Snapshot** no painel do projeto `evgabdhvekmdhfvzteow`.

```powershell
$DumpCustom = Join-Path $WorkDir "prod_evgabdhvekmdhfvzteow_pre_hotfix_$Timestamp.dump"
$DumpSchema = Join-Path $WorkDir "prod_evgabdhvekmdhfvzteow_schema_$Timestamp.sql"
$DumpData   = Join-Path $WorkDir "prod_evgabdhvekmdhfvzteow_data_$Timestamp.sql"

# Backup binario custom-format (permite pg_restore seletivo ou integral)
pg_dump "$env:PROD_DB_URL" --format=custom --schema=public --no-owner --no-privileges --file="$DumpCustom"

# Backups SQL legiveis separados (schema + dados)
pg_dump "$env:PROD_DB_URL" --schema-only --schema=public --no-owner --no-privileges --file="$DumpSchema"
pg_dump "$env:PROD_DB_URL" --data-only --schema=public --no-owner --no-privileges --file="$DumpData"

# Validar integridade dos arquivos gerados
Get-ChildItem $WorkDir | Select-Object Name, Length
Get-FileHash $DumpCustom, $DumpSchema, $DumpData -Algorithm SHA256 | Tee-Object -FilePath (Join-Path $WorkDir "backup_sha256.txt")
```

**Critério mínimo de aprovação do backup:**
- Todos os 3 arquivos criados com saída `0` (`$LASTEXITCODE -eq 0`) e tamanho > 0 bytes.
- Nenhum erro de conexão ou truncamento.

---

## 4. Etapa 3 — Aplicação Controlada do Security Hotfix 1.0

A migração [20261130120000_security_hotfix_1_0.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/migrations/20261130120000_security_hotfix_1_0.sql) executa integralmente dentro de `BEGIN; ... COMMIT;`: qualquer falha realiza rollback automático sem deixar o banco em estado parcial.

```powershell
psql "$env:PROD_DB_URL" -v ON_ERROR_STOP=1 -f "supabase/migrations/20261130120000_security_hotfix_1_0.sql" `
    | Tee-Object -FilePath (Join-Path $WorkDir "hotfix_apply.log")

if ($LASTEXITCODE -ne 0) {
    Write-Error "Migracao abortada dentro da transacao. Banco mantido intacto. Nao prosseguir para deploy."
}
```

*(Alternativa equivalente: executar o conteúdo completo de `supabase/migrations/20261130120000_security_hotfix_1_0.sql` no SQL Editor do painel Supabase de produção, confirmando retorno sem erros.)*

---

## 5. Etapa 4 — Verificações Pós-SQL Imediatas (Somente Leitura)

### 5.1 Auditoria SQL pós-Hotfix e verificação de integridade dos dados

```powershell
# 1. Auditoria read-only pos-hotfix
psql "$env:PROD_DB_URL" -v ON_ERROR_STOP=1 -f "supabase/audits/security_hotfix_1_0_prod_readonly_audit.sql" `
    | Out-File -FilePath (Join-Path $WorkDir "audit_post_hotfix.txt") -Encoding utf8

# 2. Conferencia objetiva dos invariantes de seguranca e preservacao das 30 notificacoes e 4 inscricoes
psql "$env:PROD_DB_URL" -v ON_ERROR_STOP=1 -c @"
SELECT
    (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND NOT t.tgisinternal AND t.tgname = 'trigger_push_on_insert') AS legacy_trigger_count,
    (SELECT count(*) FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = 'configuracoes_site'
       AND a.attname IN ('superfrete_token', 'correios_usuario', 'correios_senha', 'cep_origem')
       AND a.attnum > 0 AND NOT a.attisdropped
       AND (has_column_privilege('anon', c.oid, a.attnum, 'SELECT') OR has_column_privilege('authenticated', c.oid, a.attnum, 'SELECT'))) AS exposed_secret_cols,
    (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND (has_function_privilege('public', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))) AS exposed_funcs,
    (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'S'
       AND (has_sequence_privilege('anon', c.oid, 'USAGE') OR has_sequence_privilege('anon', c.oid, 'SELECT')
         OR has_sequence_privilege('authenticated', c.oid, 'USAGE') OR has_sequence_privilege('authenticated', c.oid, 'SELECT'))) AS exposed_sequences,
    EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'participantes_rifa') AS realtime_participantes_rifa,
    (SELECT has_table_privilege('anon', 'public.galeria_b2b', 'SELECT') OR has_table_privilege('authenticated', 'public.galeria_b2b', 'SELECT')) AS galeria_b2b_exposed,
    (SELECT count(*) FROM public.notificacoes_push_queue) AS notif_total,
    (SELECT count(*) FROM public.notificacoes_push_queue WHERE status = 'aprovado') AS notif_aprovado,
    (SELECT count(*) FROM public.notificacoes_push_queue WHERE status = 'enviando') AS notif_enviando,
    (SELECT count(*) FROM public.push_subscriptions) AS push_subs_total;
"@
```

**Resultados esperados obrigatórios:**
- `legacy_trigger_count = 0`
- `exposed_secret_cols = 0`
- `exposed_funcs = 0`
- `exposed_sequences = 0`
- `realtime_participantes_rifa = f` (`false`)
- `galeria_b2b_exposed = f` (`false`)
- `notif_total = 30`, `notif_aprovado = 15`, `notif_enviando = 15`, `push_subs_total = 4` (idênticos ao baseline).

### 5.2 Validação HTTP direta no PostgREST de produção (`anon`)

```powershell
$Headers = @{
    "apikey"        = $env:PROD_ANON_KEY
    "Authorization" = "Bearer $($env:PROD_ANON_KEY)"
}

# Permitido (deve retornar HTTP 200):
Invoke-RestMethod -Uri "$($env:PROD_SUPABASE_URL)/rest/v1/configuracoes_site_publica?select=campanha_ativa_id&limit=1" -Headers $Headers
Invoke-RestMethod -Uri "$($env:PROD_SUPABASE_URL)/rest/v1/produtos?select=id,nome,slug,preco&limit=1" -Headers $Headers

# Bloqueado (cada chamada abaixo DEVE retornar HTTP 401 ou 403):
foreach ($blocked in @(
    "configuracoes_site?select=superfrete_token",
    "configuracoes_site?select=*",
    "galeria_b2b?select=*",
    "premios?select=vencedor_nome",
    "cupons?select=*",
    "participantes_rifa?select=*",
    "notificacoes_push_queue?select=*",
    "push_subscriptions?select=*"
)) {
    try {
        Invoke-RestMethod -Uri "$($env:PROD_SUPABASE_URL)/rest/v1/$blocked" -Headers $Headers -ErrorAction Stop | Out-Null
        Write-Error "FALHA DE SEGURANCA: endpoint $blocked retornou 200 para anon!"
    } catch {
        $status = $_.Exception.Response.StatusCode.value__
        Write-Host "[OK BLOQUEADO] $blocked -> HTTP $status"
    }
}
```

---

## 6. Etapa 5 — Implantação do Código da Aplicação (Cloudflare Workers)

Somente após confirmação dos testes pós-SQL da Etapa 4:

```powershell
# 1. Confirmar codigo limpo e validacoes locais antes do build de producao
git status -sb
npm run typecheck
npm run lint
npm test

# 2. Construir e implantar no Cloudflare Workers (executar somente na janela aprovada)
npm run build
npx wrangler deploy
```

> **Lembrete pós-janela:** Após validar o Hotfix 1.0 estável em produção, limpar variáveis sensíveis da sessão (`Remove-Item Env:PROD_DB_URL, Env:PROD_ANON_KEY`) e confirmar se as colunas vazias em `configuracoes_site` e os tokens de `SUPERFRETE_TOKEN` / `CORREIOS_*` seguem conforme [security-hotfix-1-0-credential-rotation.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/security-hotfix-1-0-credential-rotation.md).

---

## 7. Etapa 6 — Plano de Recuperação e Rollback Controlado

### 7.1 Critérios para acionar rollback
- Erro `500` / `403` inesperado em fluxos públicos (Home, Loja, Produto, Checkout, Rifas, Feed XML Google Merchant) ou no Painel Admin após a Etapa 3 ou Etapa 5.
- Regressão no cálculo de cupons (`increment_coupon_usage`), campanhas ou reserva de rifas (`reservar_numeros_rifa`).

### 7.2 Rollback de aplicação (Cloudflare Workers)

```powershell
# Listar versoes recentes e reverter para a versao imediatamente anterior do Worker
npx wrangler deployments list --name gringa-style-loja
npx wrangler rollback --name gringa-style-loja
```

### 7.3 Rollback seguro de banco de dados

> **Atenção:** O script [20261130120000_security_hotfix_1_0_rollback.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/rollbacks/20261130120000_security_hotfix_1_0_rollback.sql) é um **rollback seguro**:
> - Remove a view `configuracoes_site_publica` e restaura as definições anteriores das 4 RPCs administrativas mantendo explicitamente `REVOKE ALL FROM PUBLIC, anon, authenticated` e `GRANT EXECUTE TO service_role`.
> - **NUNCA** restaura `trigger_push_on_insert`, **NUNCA** reintroduz o JWT legado nem o projeto `tsilaaurmpahookyanbe`, **NUNCA** expõe `superfrete_token`/`correios_usuario`/`correios_senha`, **NUNCA** recoloca `participantes_rifa` no `supabase_realtime`, e **NUNCA** altera os 30 registros de notificações ou 4 inscrições push.

```powershell
psql "$env:PROD_DB_URL" -v ON_ERROR_STOP=1 -f "supabase/rollbacks/20261130120000_security_hotfix_1_0_rollback.sql"
```

### 7.4 Último recurso — Restauração do backup completo da Etapa 2

Apenas se houver corrupção imprevista (cenário altamente improvável, dado que o Hotfix 1.0 não executa `DELETE`/`UPDATE`/`TRUNCATE` em dados):
1. Pausar tráfego ou colocar Worker em manutenção.
2. Restaurar o snapshot pré-hotfix no painel do Supabase **ou** utilizar `$DumpCustom` gerado na Etapa 2 (`pg_restore`) em instância controlada para validação antes do cutover.
