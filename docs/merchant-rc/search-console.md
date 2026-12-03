# Agente 3 · Search Console e inteligência SEO

Implementado com fixtures locais. As permissões, os tipos de pesquisa disponíveis na propriedade e a auditoria de páginas reais aguardam homologação autorizada.

## Coleta

Configure `GOOGLE_SEARCH_CONSOLE_PROPERTY` com a propriedade exata, como `sc-domain:example.test` ou `https://example.test/`. Habilite Search Console API no projeto e adicione a conta de serviço à propriedade com acesso de leitura aos relatórios. O escopo usado é `webmasters.readonly`. [Search Analytics API](https://developers.google.com/webmaster-tools/v1/searchanalytics/query)

Os datasets separam séries diárias consolidadas `daily` e recentes `provisional_daily`, páginas `pages`, consultas `queries`, pares consulta/página `query_pages`, países/dispositivos `devices_countries` e aparências `appearances`. O nome do dataset distingue tipos de busca com prefixos `image_`, `video_`, `news_`, `discover_`, `google_news_` e `web_multimodal_`. Disponibilidade e agregação dependem do tipo. Para Search Appearance, o coletor pede apenas `searchAppearance` como dimensão e usa a data da consulta de um dia. Esse recorte pode se sobrepor aos demais. [Dimensões e agregação](https://developers.google.com/webmaster-tools/v1/how-tos/all-your-data)

Os recortes detalhados consultam um dia por vez, até 28 dias por operação, com limite por página, offset, orçamento de chamadas e controle de duplicatas. Séries por data aceitam até 90 dias. Use janelas menores se atingir o limite num relatório. A data de início da janela provisória vem da API quando disponível. O fuso dos dados é America/Los_Angeles. Cobertura descreve dias observados, dados provisórios, agregação, linhas excluídas por privacidade e truncamento detectável. [Dados recentes e limites](https://developers.google.com/webmaster-tools/v1/searchanalytics/query)

Resultados detalhados são observações do provedor. A API pode omitir consultas anonimizadas, retornar apenas as linhas mais relevantes e agregar URLs no endereço canônico reconhecido pelo Google. Excluímos dimensões com indícios de identificadores diretos e URLs completas com query string, fragmento ou credenciais. A filtragem de texto é heurística e não garante identificação de todo dado pessoal presente em texto livre. Métricas ausentes permanecem indisponíveis, inclusive em dias sem linhas. [Limites dos resultados](https://developers.google.com/webmaster-tools/v1/how-tos/all-your-data)

## Inteligência

`analyzeSearchConsole` recebe conjuntos separados por granularidade e período. A visão de propriedade usa apenas a série diária. CTR é a soma dos cliques dividida pela soma das impressões. Posição pondera impressões. As séries diária, semanal (segunda-feira) e mensal contabilizam os dias observados. A comparação de páginas requer pelo menos 50 impressões no período anterior para calcular variação relativa. Consultas com pelo menos 100 impressões entram na avaliação de CTR abaixo da metade do CTR da propriedade ou posição média entre 5 e 20. Esses são limiares operacionais documentados da primeira versão, sem benchmark externo.

A análise distingue páginas comerciais e institucionais, preserva esquema HTTP/HTTPS e identifica URLs parecidas por host e caminho. Um possível conflito entre páginas comerciais na mesma consulta é hipótese quando pelo menos duas páginas, com candidatas canônicas distintas, atingem 50 impressões observadas cada. Para páginas do catálogo, ausência de linha em `pages` indica ausência de visibilidade observada dentro da janela e da amostra.

## Auditoria técnica

O diagnóstico local lê HTML público, sitemap, robots.txt e feed XML da origem configurada, com conjunto restrito de caminhos públicos, tamanho máximo por resposta e sem seguir redirecionamentos. Verifica status, presença no sitemap, canonical, diretivas de indexação, título/descrição, JSON-LD Product, links internos e coerência de preço e disponibilidade entre página, feed e catálogo quando o chamador fornece a oferta efetiva do catálogo. O diagnóstico tem escopo observacional e pode devolver `unknown` quando falta uma evidência ou quando há mais de uma oferta comparável no feed. Links de entrada são observados apenas na amostra auditada; o sitemap precisa ser um `urlset`. A validação de Schema.org é local.

## Verificação

`node --test tests/merchant-rc-collectors.test.mts` verifica a codificação das propriedades, dados provisórios, Search Appearance, cobertura, privacidade, cálculo ponderado, variantes, hipótese de canibalização e auditoria HTML/XML/robots com fixtures. A coleta e a auditoria desses testes não acessam serviços reais. O arquivo passou 10/10 testes incluindo os de Merchant e GA4.
