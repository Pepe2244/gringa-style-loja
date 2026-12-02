# Runbook de Configuração de Cloudflare Secrets e Rotação Controlada — Security Hardening 1.1

> **ATENÇÃO:** **Nenhum** Secret foi cadastrado e **nenhuma** credencial foi rotacionada automaticamente nesta entrega. Todos os comandos abaixo devem ser executados pelo proprietário/operador em sessão PowerShell local autorizada.  
> **Prioridade Imediata:** Substituir `ADMIN_PASSWORD` (exposta no relatório anterior e no histórico `d58ffa7`) junto com a migração para Cloudflare Secrets **sem aguardar o desenvolvimento completo do Merchant 3.0**.

---

## 1. Impacto e Estratégia de Cada Rotação

| Ordem | Credencial | Motivo | Impacto na Loja / Admin | Estratégia Zero-Downtime |
| --- | --- | --- | --- | --- |
| **1 (Imediato)** | `ADMIN_PASSWORD` + `ADMIN_SESSION_SECRET` | `ADMIN_PASSWORD` revelada em relatório anterior e em `d58ffa7`; `ADMIN_SESSION_SECRET` ausente | Sessões antigas do painel `/admin` são invalidadas imediatamente (comportamento desejado no Hardening 1.1); loja pública **não é afetada** | Cadastrar via `wrangler secret put` -> testar login `/admin` -> remover variável plaintext do painel Cloudflare |
| **2 (Crítico)** | `R2_ACCESS_KEY_ID` + `R2_SECRET_ACCESS_KEY` | Expostas em `d58ffa7` e em plaintext no Worker | Afeta **apenas uploads novos** no `/api/upload` (admin); imagens públicas servidas via `r2.dev` **não sofrem indisponibilidade** | Gerar novo R2 API Token (Object Read & Write no bucket) -> atualizar Secrets -> testar upload no admin -> revogar R2 token antigo |
| **3 (Alto)** | `SUPERFRETE_TOKEN` | Exposto em `d58ffa7`, `84fca2a`, `a467bb6` e em plaintext no Worker | Afeta cotação online em `POST /api/shipping`; caso haja falha momentânea, `lib/shipping.ts` ativa fallback regional automático | Gerar novo token no painel SuperFrete -> atualizar Secret -> testar `POST /api/shipping` (`is_estimate: false`) -> revogar token antigo |
| **4 (Crítico)** | `SUPABASE_SERVICE_ROLE_KEY` (+ `PAYMENT_ACCESS_SECRET` opcional) | Exposta em `d58ffa7` e em plaintext no Worker | Operações administrativas, feed `/api/google-feed`, checkout e links de pagamento de rifa emitidos nas últimas 24h (`lib/payment-access.ts`) | **NÃO rotacionar o JWT Secret do Supabase indiscriminadamente** (ver Seção 2); usar Secret Key compatível/rotação controlada em janela de baixo tráfego |
| **5 (Alto - Legado)** | JWT `service_role` de `tsilaaurmpahookyanbe` | Exposto no trigger `trigger_push_on_insert` (produção) e em `db1938b` | Zero impacto na loja atual (projeto antigo desativado) | Remover trigger via Hotfix 1.0 em produção; se o projeto antigo for reativado um dia, rotacionar JWT Secret lá antes |

---

## 2. Regra Especial para Supabase (`SUPABASE_SERVICE_ROLE_KEY`)

> **NÃO rotacione indiscriminadamente o JWT Secret (`JWT_SECRET`) do projeto Supabase `evgabdhvekmdhfvzteow`!**

Rotacionar o `JWT_SECRET` global invalida simultaneamente:
- A `NEXT_PUBLIC_SUPABASE_ANON_KEY` em cache no navegador/CDN/build até novo deploy;
- Qualquer sessão `authenticated` ou assinatura JWT baseada no segredo legado;
- Integrações que dependam dos JWTs padrão.

**Procedimento recomendado para o projeto `evgabdhvekmdhfvzteow`:**
1. Se o projeto utilizar o modelo novo de **Supabase API Keys (`sb_secret_...`)**, crie uma **nova Secret Key** no painel *Project Settings -> API Keys*, atualize `SUPABASE_SERVICE_ROLE_KEY` no Cloudflare Secrets, valide `/api/google-feed` e `/admin`, e então revogue a chave anterior sem tocar no `JWT_SECRET` nem na chave `anon` pública.
2. Caso o projeto ainda utilize apenas a chave `service_role` JWT legada sem chaves `sb_secret_*` independentes, **planeje uma janela específica** após confirmar que nenhuma integração externa depende dela e atualize imediatamente `NEXT_PUBLIC_SUPABASE_ANON_KEY` + `SUPABASE_SERVICE_ROLE_KEY` juntos caso o `JWT_SECRET` precise ser regenerado.
3. Antes ou junto da rotação de `SUPABASE_SERVICE_ROLE_KEY`, recomenda-se cadastrar também `PAYMENT_ACCESS_SECRET` (32+ bytes aleatórios) via `wrangler secret put` para que tokens de pagamento de rifa (`24h` TTL) não dependam da `SUPABASE_SERVICE_ROLE_KEY`.

---

## 3. Passo a Passo — Comandos PowerShell (NÃO EXECUTAR SEM AUTORIZAÇÃO)

### Passo 1 — Conferir versão e segredos atuais do Worker

```powershell
npx wrangler --version
npx wrangler secret list --name gringa-style-loja
npx wrangler deployments list --name gringa-style-loja
```

### Passo 2 — Gerar segredos criptográficos fortes em memória (nunca gravar em arquivo no repo)

```powershell
# Gera ADMIN_SESSION_SECRET e PAYMENT_ACCESS_SECRET aleatorios de 32 bytes (64 hex chars) em memoria
Add-Type -AssemblyName System.Security
function New-HexSecret {
    $bytes = New-Object byte[] 32
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    ($bytes | ForEach-Object { $_.ToString("x2") }) -join ""
}
Write-Host "Gere ADMIN_PASSWORD forte manualmente no seu gerenciador de senhas."
Write-Host "Use [New-HexSecret] localmente ao colar no prompt interativo do wrangler secret put."
```

### Passo 3 — Cadastrar os Cloudflare Secrets (interativo via `wrangler secret put`)

> **Importante:** O comando `npx wrangler secret put <NOME> --name gringa-style-loja` solicita o valor de forma interativa e mascarada, sem gravá-lo no histórico do PowerShell nem em `wrangler.jsonc`.

```powershell
# 1. Prioridade imediata: Senha administrativa e segredo de sessao
npx wrangler secret put ADMIN_PASSWORD --name gringa-style-loja
npx wrangler secret put ADMIN_SESSION_SECRET --name gringa-style-loja

# 2. Credenciais Cloudflare R2 (novas chaves geradas no painel R2)
npx wrangler secret put R2_ACCESS_KEY_ID --name gringa-style-loja
npx wrangler secret put R2_SECRET_ACCESS_KEY --name gringa-style-loja

# 3. Token SuperFrete (novo token gerado no painel SuperFrete)
npx wrangler secret put SUPERFRETE_TOKEN --name gringa-style-loja

# 4. Supabase Service Role / Secret Key (conforme Secao 2)
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY --name gringa-style-loja

# 5. Recomendado: segredo dedicado para tokens de pagamento de rifa (24h)
npx wrangler secret put PAYMENT_ACCESS_SECRET --name gringa-style-loja
```

### Passo 4 — Remover variáveis Plaintext antigas do Painel Cloudflare

No painel da Cloudflare (**Workers & Pages -> `gringa-style-loja` -> Settings -> Variables and Secrets**):
1. Confirmar que `ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `SUPERFRETE_TOKEN` (e `PAYMENT_ACCESS_SECRET`) aparecem como tipo **Secret**.
2. Remover quaisquer entradas duplicadas do tipo **Text / Plaintext** para essas chaves sensíveis.
3. Manter como **Text / Plaintext** apenas as variáveis públicas de `wrangler.jsonc` (`NEXT_PUBLIC_*`, `R2_ACCOUNT_ID`, `R2_BUCKET_NAME`, `MERCHANT_3_ALPHA_ENABLED=false`).

### Passo 5 — Confirmar lista de Secrets e atualizar `.env.local` local

```powershell
# Deve listar todos os Secrets cadastrados (sem exibir valores)
npx wrangler secret list --name gringa-style-loja
```

Atualize manualmente o arquivo local `.env.local` (não versionado) com as mesmas credenciais rotacionadas para manter paridade em testes locais.

### Passo 6 — Validação Pós-Rotação

```powershell
$SiteUrl = "https://gringastylebr.com.br"

# 1. Confirmar as 7 rotas publicas HTTP 200
foreach ($path in @("/", "/loja", "/rifa", "/acompanhar-rifa", "/gs-servicos-industriais", "/api/google-feed", "/sitemap.xml")) {
    $resp = Invoke-WebRequest -Uri "$SiteUrl$path" -UseBasicParsing -TimeoutSec 20
    Write-Host "$path -> HTTP $($resp.StatusCode)"
}

# 2. Testar login admin com a NOVA senha e rejeicao da senha antiga (via navegador ou POST /api/admin/login)
# 3. Testar cotacao nacional POST /api/shipping e confirmar is_estimate = false
# 4. Testar upload de imagem de teste no painel /admin (R2)
# 5. Somente apos todos os testes OK: revogar as chaves antigas no R2, SuperFrete e Supabase
```

---

## 4. Plano de Recuperação / Rollback da Rotação

- **Regra de ouro:** Nunca revogue a chave antiga no provedor externo (R2, SuperFrete, Supabase) **antes** de validar a chave nova no Worker `gringa-style-loja`.
- Se o novo valor apresentar erro de digitação ou rejeição:
  1. Reexecute `npx wrangler secret put <NOME> --name gringa-style-loja` com o valor corrigido (ou temporariamente com o valor antigo ainda não revogado, em caso de emergência operacional).
  2. Se um deploy de código causou erro junto à rotação, reverta o Worker via `npx wrangler rollback --name gringa-style-loja` (os Secrets permanecem preservados graças a `keep_vars: true`).
