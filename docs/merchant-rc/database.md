# Agente 1 — Dados, segurança e consistência

A fundação adiciona streams identificados por fonte, propriedade, dataset e versão. Jobs têm lease e fence por stream. Dias publicados registram revisão, horário e cobertura. Linhas são chaveadas por data mais hash da representação JSONB canônica das dimensões. A substituição de uma janela só ocorre quando o lote termina com sucesso, na mesma transação em que atualiza checkpoint e job. Respostas antigas não substituem um fence mais novo.

A associação de produto dá preferência a identidades validadas. A projeção dos status oficiais só contribui quando pertence a uma sincronização completa, sem ofertas duplicadas, na conta e no fence corretos. A camada Merchant Reports avalia o contexto de mercado, tipo de loja e método antes de atribuir produto. Custos e vendas continuam separados na estrutura de conversões.

A segunda migration introduz a geração de recálculo persistida mesmo com catálogo vazio. A RC lê evidências de catálogo, políticas, status, issues, integração, job e recomendações em uma única visão do PostgreSQL. O commit RC valida geração e revisão. Uma mudança intermediária nos dados observados invalida a gravação. O contrato Beta mantém a entrada e a reconciliação já usadas pelos chamadores.

As seis migrations têm scripts de reversão. O rollback físico requer exportação da base RC e deve seguir ordem decrescente. Sem rollback de dados, desligar a RC preserva estruturas persistidas e deixa as funções Beta disponíveis.

A fixture local usa as roles Supabase da imagem PostgreSQL 17, a baseline sanitizada e quatro buckets vazios para verificar o SQL de Storage. Os testes de PostgREST, a configuração do banco real e os resultados do gate ficam identificados no [relatório de QA](qa.md).
