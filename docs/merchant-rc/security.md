# Segurança e privacidade

## Controles

- Rotas administrativas verificam sessão. Mutações exigem origem compatível. O endpoint agendado tem segredo independente, comparação em tempo constante e flags adicionais.
- Tabelas RC usam RLS e ACLs de serviço. RPCs transacionais revogam EXECUTE de `PUBLIC`, `anon` e `authenticated`. Funções de elevação fixam o `search_path` e qualificam tabelas e funções de aplicação.
- A Merchant API aceita consultas de leitura. O caminho de Reports usa POST específico de consulta. O XML continua sendo a fonte primária.
- OAuth limita a origem do token e do provedor. Respostas de erro são classificadas por código, evitando a inclusão de bodies externos em logs e respostas administrativas.
- A exportação CSV aplica escape de texto e neutraliza fórmulas nas dimensões. Relatórios não incluem atribuição pseudônima, dados de entrega ou campos de contato. Os coletores omitem padrões de identificadores diretos e restringem URLs de entrada conforme o conjunto.
- O outbox valida consentimento, timestamp, valor do pedido, identificador estável e idempotência. A confirmação comercial é protegida por sessão administrativa e compara o pagamento informado ao total persistido.
- As rotas RC de cotação, métricas e auditoria aplicam escopos de consulta, tempo e volume. O pacote de entrega exclui arquivos reais de ambiente, build, caches, repositório Git e dumps.

## Auditoria do artefato

O build de QA usa uma pasta de trabalho sanitizada, dados ausentes simulados e credenciais de fixture. A auditoria inspeciona conteúdo de JS, mapas, diretórios de build, variáveis incorporadas, arquivos compactados e ambos os ZIPs. Os artefatos fonte preservam a configuração pública existente necessária aos contratos atuais. Consulte [QA](qa.md) para a contagem e os resultados por artefato.

## Riscos residuais

- A validação de permissões reais, envio Measurement Protocol e certificação logística exigem ambiente autorizado. GA4 pode conter eventos históricos do checkout anterior. A receita comercial usa a confirmação local.
- Relatórios de consultas fornecidos pelo Search Console dependem das regras de anonimização e podem conter texto livre. Painéis e CSVs requerem acesso administrativo.
- A aplicação registra apenas informações operacionais necessárias. Controle de retenção e auditoria devem integrar a política operacional do ambiente antes da ativação.
- Compatibilidade do build e validação estática de configuração têm escopo diferente da execução do Worker sob limites reais de CPU e chamadas.
