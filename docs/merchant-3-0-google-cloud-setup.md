# Configuração do Google Cloud e Merchant Center — Merchant 3.0 Alpha

Este guia descreve como configurar o projeto Google Cloud, registrar a integração na **Google Merchant API v1** e cadastrar os segredos necessários para consulta oficial **somente leitura**.

> **Importante:** Nunca grave chaves privadas, JSONs de Conta de Serviço ou tokens no código-fonte, no banco Supabase ou no painel administrativo. Use exclusivamente variáveis de ambiente / `wrangler secret put`.

---

## 1. Endpoints, Escopo OAuth e Requisitos Oficiais (Merchant API v1)

- **Escopo OAuth 2.0 oficial:** `https://www.googleapis.com/auth/content`
- **Base URL oficial:** `https://merchantapi.googleapis.com`
- **Endpoints usados pela Fase Alpha (exclusivamente leitura):**
  - `GET /products/v1/accounts/{account}/products` (lista produtos processados com `offerId` e `productStatus`)
  - `GET /datasources/v1/accounts/{account}/dataSources` (lista fontes de dados da conta)
  - *(Suportado no cliente REST para relatórios futuros, também somente leitura)* `POST /reports/v1/accounts/{account}/reports:search`
- **Registro obrigatório do projeto GCP (`accounts.developerRegistration:registerGcp`):**
  - A Merchant API v1 exige que o projeto Google Cloud (GCP) que origina as chamadas esteja explicitamente registrado na conta de produção do Google Merchant Center antes da primeira requisição (caso contrário a API pode retornar `401`/`403`).
  - O registro é executado **uma única vez** por um usuário com perfil **Admin** no Merchant Center, apontando para um e-mail humano/grupo técnico válido em `developerEmail` (nunca `*.gserviceaccount.com`).

---

## 2. Preparação no Google Cloud Console

1. Acesse o [Google Cloud Console](https://console.cloud.google.com/) e selecione ou crie o projeto (ex.: `gringa-style-merchant-3`).
2. Em **APIs e Serviços → Biblioteca**, habilite:
   - **Merchant API** (`merchantapi.googleapis.com`)
   *(Na fase RC serão habilitadas também Google Search Console API e Google Analytics Data API.)*
3. Em **IAM e Administração → Contas de Serviço**, clique em **Criar conta de serviço**:
   - Nome sugerido: `gringa-merchant-sync`
   - Não é necessário conceder papel amplo no projeto GCP para leitura no Merchant Center.
4. Na conta de serviço criada, acesse **Chaves → Adicionar chave → Criar nova chave → JSON** e salve o arquivo com segurança fora do repositório.

---

## 3. Permissões no Google Merchant Center e Registro do Projeto GCP

### Passo 3.1 — Registrar o Projeto GCP (execução única)

Um administrador humano da conta do Merchant Center (com site verificado e reivindicado) deve executar o registro vinculando o projeto GCP à conta de produção:

- Endpoint oficial:
  `POST https://merchantapi.googleapis.com/accounts/v1/accounts/{MERCHANT_ACCOUNT_ID}/developerRegistration:registerGcp`
- Payload JSON:
  ```json
  {
    "developerEmail": "contato-tecnico@seudominio.com.br"
  }
  ```
- **Atenção:** Utilize o OAuth Playground / `gcloud` autenticado com sua conta humana Admin no Merchant Center (com o mesmo projeto GCP selecionado como OAuth Client/Projeto) e informe um e-mail humano/grupo válido em `developerEmail` — informar e-mail `*.gserviceaccount.com` retorna `400 INVALID_ARGUMENT`.

### Passo 3.2 — Conceder menor privilégio à Conta de Serviço

1. Acesse o [Google Merchant Center](https://merchants.google.com/) → **Configurações → Pessoas e acesso → Adicionar usuário**.
2. Informe o `client_email` da Conta de Serviço (`gringa-merchant-sync@...@iam.gserviceaccount.com`).
3. Para uso contínuo da **Fase Alpha (somente leitura)**, atribua o perfil **Padrão (Standard)** — evitando permissão **Admin** na conta de serviço contínua.
4. **Não altere nem remova o Feed XML primário (`/api/google-feed`)** nas Fontes de Dados do Merchant Center.

---

## 4. Variáveis de Ambiente e Wrangler Secrets (Exemplos Fictícios)

> Em **produção (`NODE_ENV=production`)**, `MERCHANT_3_ALPHA_ENABLED` é **desativada por padrão (fail-closed)** até você definir explicitamente `MERCHANT_3_ALPHA_ENABLED=true`.

| Variável | Onde Configurar | Exemplo Fictício | Obrigatória na Alpha? |
|---|---|---|---|
| `MERCHANT_3_ALPHA_ENABLED` | Env / `wrangler.jsonc` ou Secrets | `false` *(iniciar desligada; mudar para `true` ao liberar)* | Sim |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | `.env.local` / `wrangler secret put` | `{"type":"service_account","project_id":"gringa-demo","private_key_id":"abc123","private_key":"-----BEGIN PRIVATE KEY-----\nEXEMPLO\n-----END PRIVATE KEY-----\n","client_email":"sync@gringa-demo.iam.gserviceaccount.com","token_uri":"https://oauth2.googleapis.com/token"}` | Sim *(ou usar `GOOGLE_SA_CLIENT_EMAIL` + `GOOGLE_SA_PRIVATE_KEY`)* |
| `GOOGLE_SA_CLIENT_EMAIL` | Alternativa ao JSON | `sync@gringa-demo.iam.gserviceaccount.com` | Opcional |
| `GOOGLE_SA_PRIVATE_KEY` | Alternativa ao JSON | `"-----BEGIN PRIVATE KEY-----\nEXEMPLO\n-----END PRIVATE KEY-----\n"` | Opcional |
| `CRON_SECRET` | `wrangler secret put` | `exemplo-segredo-cron-aleatorio-64-caracteres` | Sim *(manter cron agendador desligado até 1ª sync manual)* |
| `UPSTASH_REDIS_REST_URL` | Já configurada | `https://exemplo-redis.upstash.io` | Opcional *(fallback memória ativo se ausente)* |
| `UPSTASH_REDIS_REST_TOKEN` | Já configurada | `exemplo-token-upstash` | Opcional |
| `SUPERFRETE_TOKEN` | Já configurada | `exemplo-token-superfrete` | Já existente *(validar operação real)* |

Comandos Wrangler para produção (executar apenas no momento autorizado):

```powershell
npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON
npx wrangler secret put CRON_SECRET
```

---

## 5. Como Ativar e Testar de Forma Controlada

1. Faça backup do Supabase e aplique em ordem:
   - `supabase/migrations/20261201000000_merchant_2_1_logistics_and_policies.sql`
   - `supabase/migrations/20261205000000_merchant_3_0_alpha_core.sql`
   - `supabase/migrations/20261206000000_merchant_3_0_alpha4_stability.sql`
2. Defina `MERCHANT_3_ALPHA_ENABLED=true` apenas após validar o deploy com a flag desligada.
3. Acesse `/admin → Diagnóstico Merchant → Merchant 3.0 Alpha`.
4. Confirme que **Prontidão de Credenciais** exibe `Configurado` para `Google Service Account` e `CRON_SECRET`.
5. Informe o `Merchant Account ID`, marque **Ativa**, clique em **Salvar IDs** e execute **Consultar Status Google (Leitura)**.
6. Valide que `sync_mode` permanece `xml_primary_api_readonly` e que o feed `/api/google-feed` continua servindo os 22 produtos normalmente.
