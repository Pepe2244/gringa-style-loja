# Arquivo Histórico de Migrations (Fora da Cadeia Ativa)

Este diretório preserva integralmente os arquivos históricos fora da cadeia ativa de `supabase/migrations/`:

1. Os **três arquivos originais de migration** extraídos de `f7d0b12~1` (que **permanecem também registrados** em `supabase_migrations.schema_migrations` na produção e devem coexistir na pasta ativa `supabase/migrations/` para compatibilidade real do Supabase CLI `3.5.0` — ver `M03`).
2. A migration consolidada **`20261030000000_consolidated_schema_and_policies.sql`**, movida para este arquivo histórico por divergir do schema real de produção (`gringa_recovery`: `b2b_assets`, `cupons`, `configuracoes`, `push_subscriptions` e ausência de `galeria_b2b`). **Nunca reexecutar nem registrar `20261030000000` como `applied` em produção.**

> **Regra operacional:** `20261030000000_consolidated_schema_and_policies.sql` jamais deve retornar para `supabase/migrations/` nem ser executada contra o banco de produção.

## Inventário Preservado

| Versão | Arquivo | SHA-256 | Registro no Histórico Remoto (`schema_migrations`) | Equivalência / Estado Atual |
|---|---|---|---|---|
| `20261005000100` | `20261005000100_secure_admin_rls.sql` | `2602E6260820443B6FE5852C9240E147A4326F9BBF9A457E0D418EF01765594F` | Presente (`secure_admin_rls`) | Cópia arquivada; mantida em `supabase/migrations/` para reconciliação nativa do CLI (`M03`) |
| `20261006000100` | `20261006000100_atomic_raffle_operations.sql` | `36E799826E7FD9E04F2D3387C064148F7BF409B412B822E9B8ED3F1587852156` | Presente (`atomic_raffle_operations`) | Cópia arquivada; mantida em `supabase/migrations/` para reconciliação nativa do CLI (`M03`) |
| `20261014000100` | `20261014000100_fix_raffle_multi_prize_draw.sql` | `40B96D5CC52EBAD28AD0EEC6215E4CB6CF3D7F59D284BA07E1C42116D4748A1A` | Presente (`fix_raffle_multi_prize_draw`) | Cópia arquivada; mantida em `supabase/migrations/` para reconciliação nativa do CLI (`M03`) |
| `20261030000000` | `20261030000000_consolidated_schema_and_policies.sql` | `54D1A70BDE9BD3BF27BC3D36378040396FF022518E9C622EEEABBB24A5A0A4F0` | **Ausente** (nunca aplicada na produção real) | **APOSENTADA / ARQUIVADA** — nunca executar ou marcar como `applied` |

## Rastreabilidade
- Os 3 arquivos de outubro (`20261005`, `20261006`, `20261014`) foram extraídos diretamente de `git show f7d0b12~1:supabase/migrations/<arquivo>`.
- `20261030000000_consolidated_schema_and_policies.sql` foi movida de `supabase/migrations/` na revisão independente Final Gate 1.1 para eliminar divergências de contagem (`11` versões unificadas entre código e runbook) e impedir execução/registro indevido.
- `migration_history_original.csv` permanece fora do repositório e fora de qualquer pacote ZIP de entrega (`S03`).
