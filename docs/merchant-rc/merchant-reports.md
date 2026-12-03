# Agente 2 · Merchant Reports e desempenho de produtos

Implementado com fixtures locais. A validação de permissões, combinações de campos e disponibilidade de dados na conta Merchant aguarda homologação autorizada.

## Implementação

O coletor consulta a Merchant API v1 por `POST reports:search`. As consultas MCQL são definidas no código e aceitam exclusivamente datas validadas. O transporte valida a allowlist da API existente, usa o escopo OAuth exigido e rejeita redirecionamentos. O mesmo modo de produção continua baseado no feed XML. [Merchant Reports v1](https://developers.google.com/merchant/api/reference/rest/reports_v1/accounts.reports/search)

| Dataset | Granularidade | Métricas |
| --- | --- | --- |
| `daily` | Data, método, país do cliente, tipo de loja | Impressões, cliques, CTR |
| `product` | Dimensões de `daily`, mais oferta | Impressões, cliques, CTR |
| `category` | Dimensões de `daily`, mais categoria de nível 1 | Impressões, cliques, CTR |
| `organic_conversions` | Dimensões de `product`, método `ORGANIC` e moeda quando retornada | Impressões, cliques, CTR, conversões, taxa e valor |
| `non_product` | Data | Impressões, cliques e CTR de páginas sem produto |

O método orgânico é o único consultado para conversões. Conversões e valor usam a data da conversão, enquanto a taxa usa a data da impressão. A taxa é preservada na granularidade diária fornecida e não deve ser recalculada como razão entre conversões e cliques de um mesmo intervalo. Valores de conversão usam unidade monetária e moeda retornada. [Campos e métodos suportados](https://developers.google.com/merchant/api/reference/rest/reports_v1/accounts.reports#productperformanceview)

A API de performance retorna identificador de oferta sem feed label e idioma. O vínculo ao catálogo exige uma identidade oficial inequívoca para conta, oferta, mercado, tipo de loja e método. Linhas ambíguas ou sem identidade continuam disponíveis para observação e não são atribuídas a um produto. O título não participa da correspondência. O percentual de cobertura de identidade deve ser calculado sobre as linhas da granularidade de produto. [Referência de produtos e performance](https://developers.google.com/merchant/api/reference/rest/reports_v1/accounts.reports)

## Execução

Use a conta da integração Merchant presente no banco ou `GOOGLE_MERCHANT_ID` para configuração sem vínculo no banco. A conta de serviço usa `GOOGLE_SERVICE_ACCOUNT_JSON` ou as variáveis separadas já suportadas. Conceda `PERFORMANCE_REPORTING` no Merchant Center e habilite Merchant API no projeto Google. A configuração local apenas confirma a presença dos dados; uma coleta bem-sucedida comprova acesso ao dataset executado. [Permissões Merchant](https://developers.google.com/merchant/api/guides/reports/get-started#prerequisites)

Cada coleta cobre até 90 dias e busca no máximo 16 páginas de 250 linhas. O transporte compartilha o orçamento de 34 chamadas de relatório por padrão e prazo de 45 s, com retentativas limitadas para falhas transitórias e `Retry-After` curto. Falhas de autenticação e permissão, respostas inválidas, datas inconsistentes, linhas repetidas e tokens circulares têm códigos distintos. A resposta armazena metadados de cobertura e a data mais recente observada. Reimporte a janela recente para capturar revisões e divida backfills de alta cardinalidade em intervalos menores.

Uma métrica omitida vira `null`. Um zero explicitamente recebido permanece zero. Janelas vazias registram ausência de observação, inclusive quando o provedor omite linhas. Coletas incompletas deixam o conjunto consolidado anterior disponível. A avaliação de atraso deve comparar a data mais recente observada com o fim da janela de análise. A própria API pode retornar menos linhas que o limite de página, portanto o coletor depende do próximo token para identificar o fim da paginação.

## Verificação

`node --test tests/merchant-rc-collectors.test.mts` cobre paginação, associação com escopo, ausência versus zero, moeda, conversões, duplicatas, datas fora do calendário, falhas HTTP, timeout, limite e códigos redigidos. Foram usados somente mocks. O primeiro teste isolado encontrou sintaxe TypeScript incompatível com o modo strip-only do Node. A correção eliminou parameter properties e a reexecução aprovou os 10 testes do arquivo.

O volume depende da cardinalidade dos recortes: 4.000 linhas de relatório por execução, até 250 numa página. A leitura usa o limite padrão de 34 requisições por execução de relatório, mais eventual OAuth. A habilitação e a certificação ao vivo da conta seguem pendentes.
