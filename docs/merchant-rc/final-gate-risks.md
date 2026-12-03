# Integration Final Gate 1.0 — Riscos residuais

| Dependência | Impacto | Condição para ativação |
| --- | --- | --- |
| Medidas físicas e embalagem real | Preço e prazo reais podem divergir da simulação | Conferir peso, dimensões e origem de postagem de cada item elegível |
| Cadeia logística e fornecedor | Disponibilidade e cotação de transporte dependem de configuração e contrato | Validar SuperFrete, os serviços atendidos, origens, limites, cache e comportamento para frete manual |
| Permissões e dados Google | Relatórios podem retornar acesso negado, dados parciais ou séries com baixa cobertura | Validar a conta Merchant e as propriedades Search Console e GA4 com janela conhecida e apropriadamente consolidada |
| Measurement Protocol | Transporte aceito pode ter ingestão ainda desconhecida | Confirmar evento legítimo de teste autorizado, reconcile os estados e verifique privacidade e deduplicação |
| Agendamento Cloudflare | Capacidade do plano, cadência e configuração de agendamento dependem do Worker real | Confirmar limites e duração em homologação. Habilitar por etapas, testar desligamento e observar backlog |
| Concorrência operacional | Falhas de rede e ambiguidade de confirmação podem exigir revisão humana | Verificar recuperação de lease, métricas, alertas, limites e teto de tentativas |
| Painel e checkout | Experiência visual e pagamentos de ponta a ponta requerem revisão humana | Testar em navegador de homologação. Manter as flags públicas desligadas até a aprovação comercial |
| Dados comerciais | A comparabilidade exige cobertura e critérios de cálculo equivalentes | Usar a marcação de cobertura e a composição de cada score ao comparar produtos e períodos |
