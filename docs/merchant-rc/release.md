# Relatório consolidado Merchant 3.0 RC e Stable

A entrega parte de `4f2f8efa2025bc11b6b25272cfb1db6278090942`. A árvore Git inicial estava limpa. O projeto mantém as 12 migrations históricas e acrescenta seis migrations incrementais com rollback, de `20261209000000` a `20261213000000`. Os ZIPs e o manifesto SHA256 correspondem à árvore de trabalho e podem ser auditados sem acesso ao ambiente real.

| Frente | Estado operacional |
| --- | --- |
| Banco, ACLs e fencing | Implementados. A validação local e os limites da fixture estão no relatório de QA. |
| Merchant Reports v1 | Implementado com mocks. Aguarda configuração, autorização e coleta real na conta. |
| SEO e Search Console | Implementados com mocks. A cobertura detalhada do provedor e o domínio real aguardam validação. |
| GA4 Data API | Implementada com mocks. Aguarda habilitação e visualização de dados reais da propriedade. |
| Confirmação comercial e conversões | Confirmação e processamento testados em PostgreSQL e transporte simulado. Envio externo aguarda homologação. |
| Scoring comercial e recomendações | Fórmula versionada e recálculo integrado. Preenchimento depende de dados com cobertura e idade suficientes. |
| Logística e procedência | Homologação externa depende das medições físicas, credenciais e testes do cache ao vivo. |
| Operações | Entrada administrativa e HTTP preparadas, sem agendamento configurado. Capacidade de execução real requer medição de Worker. |
| Painel | Abas integradas ao Merchant Intelligence Center. Experiência visual segue o painel existente. |
| Merchant 3.1 AI | Fora do escopo. |

O gate local registrou 292 testes aprovados, zero falhas e zero ignorados. TypeScript, ESLint, build e rollback SQL passaram. A Stable operacional depende de homologação autorizada em ambiente real. Consulte o [relatório de QA](qa.md) para os números, falhas iniciais, correções e testes pendentes. Consulte [segurança](security.md) para a auditoria e [runbooks](runbooks.md) para ativação, rollback e recuperação.

## Dependências externas

- Permissões e identificadores de cada conta e propriedade Google. Autorização do responsável para validar os serviços ao vivo.
- Evidências aprovadas de peso e embalagem dos produtos. Certificação de SuperFrete e cache distribuído. Confirmação de capacidades do plano contratado.
- Configuração do agendador, limites, retenção e segredos no ambiente de homologação. Conferência das preferências de consentimento e da propriedade GA4.
- Receita por item após descontos, atribuição de lead por produto e análise de ciclos de compra dependem de dados comerciais verificáveis. A receita confirmada da loja é apresentada separadamente.

A organização respeitou o limite de agentes simultâneos do ambiente. Houve trabalho especializado em banco, coleta Google, conversões, logística e QA. O coordenador implementou scoring comercial, operações, painel, integração e empacotamento. Os relatórios seguem as nove responsabilidades da operação.
