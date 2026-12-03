# Agente 7 — Automações e monitoramento

O endpoint de Cron recebe uma operação por invocação. O painel executa as mesmas operações administrativas com dry-run padrão. A coleta manual funciona com a flag individual da fonte. As rotinas usam leases e fencing dos respectivos módulos e persistência no PostgreSQL. Cron e conversões externas exigem modo Stable.

A aba exibe tentativa, conclusão, estado, latência, quantidade de registros e orçamento de chamadas. A avaliação de alertas gera chaves estáveis para falhas repetidas, atualização atrasada, cobertura parcial, volume de chamadas, reprovação oficial, divergência cadastral, conversões pendentes e lacunas logísticas. O histórico de modificação de dados é redigido e a retenção de métricas registra o volume removido em transação.

Reprocessamentos manuais são feitos com janelas explícitas. A configuração de uma agenda externa, capacidade do plano e janelas regulares depende de homologação. A queda de visibilidade elegível aparece na central de recomendações. O histórico de operações recentes tem paginação limitada pelo servidor e o agendador é responsável pelo horário de próximas execuções.
