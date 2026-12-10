import 'server-only';

import { createSupabaseAdminClient } from '@/lib/supabase-admin';
import {
    applySettlementToEndereco,
    StoreCheckoutError,
    type StoreOrderRecord,
    type StoreOrderRepository,
    type StoreOrderSettlement,
    type StoreOrderVerificationAttempt,
} from '@/lib/infinitepay/store-checkout';

export function createSupabaseStoreOrderRepository(): StoreOrderRepository {
    return {
        async createPendingOrder(record: StoreOrderRecord): Promise<StoreOrderRecord> {
            const client = createSupabaseAdminClient();
            const payload = {
                codigo_pedido: record.codigo_pedido,
                cliente_nome: record.cliente_nome,
                cliente_email: record.cliente_email,
                cliente_telefone: record.cliente_telefone,
                endereco_entrega: record.endereco_entrega,
                itens: record.itens,
                subtotal: record.subtotal,
                desconto: record.desconto,
                frete: record.frete,
                total: record.total,
                metodo_pagamento: record.metodo_pagamento,
                status_pagamento: record.status_pagamento,
                cupom_aplicado: record.cupom_aplicado,
            };

            const { data, error } = await client
                .from('pedidos')
                .insert(payload)
                .select('*')
                .single();

            if (error || !data) {
                throw new StoreCheckoutError(
                    error?.message || 'Não foi possível registrar o pedido pendente.',
                    500
                );
            }

            return data as StoreOrderRecord;
        },

        async getOrderByNsu(orderNsu: string): Promise<StoreOrderRecord | null> {
            const client = createSupabaseAdminClient();
            const { data, error } = await client
                .from('pedidos')
                .select('*')
                .eq('codigo_pedido', orderNsu)
                .maybeSingle();

            if (error) {
                throw new StoreCheckoutError(
                    error.message || 'Erro ao consultar pedido na base de dados.',
                    500
                );
            }

            return (data as StoreOrderRecord | null) ?? null;
        },

        async markOrderPaidIfPending(
            orderNsu: string,
            settlement: StoreOrderSettlement
        ): Promise<{ updated: boolean; order: StoreOrderRecord | null }> {
            const client = createSupabaseAdminClient();
            const existing = await this.getOrderByNsu(orderNsu);
            if (!existing) {
                return { updated: false, order: null };
            }

            if (existing.status_pagamento !== 'pendente') {
                return { updated: false, order: existing };
            }

            const baseEndereco =
                existing.endereco_entrega && typeof existing.endereco_entrega === 'object'
                    ? existing.endereco_entrega
                    : {};
            const nextEndereco = applySettlementToEndereco(baseEndereco, settlement);

            const { data: updatedRows, error } = await client
                .from('pedidos')
                .update({
                    status_pagamento: 'pago',
                    endereco_entrega: nextEndereco,
                })
                .eq('codigo_pedido', orderNsu)
                .eq('status_pagamento', 'pendente')
                .select('*');

            if (error) {
                throw new StoreCheckoutError(
                    error.message || 'Erro ao atualizar status do pedido.',
                    500
                );
            }

            if (updatedRows && updatedRows.length > 0) {
                return { updated: true, order: updatedRows[0] as StoreOrderRecord };
            }

            const latest = await this.getOrderByNsu(orderNsu);
            return { updated: false, order: latest };
        },

        async recordVerificationAttempt(
            orderNsu: string,
            attempt: StoreOrderVerificationAttempt
        ): Promise<void> {
            try {
                const client = createSupabaseAdminClient();
                const existing = await this.getOrderByNsu(orderNsu);
                if (!existing || existing.status_pagamento !== 'pendente') {
                    return;
                }

                const baseEndereco =
                    existing.endereco_entrega && typeof existing.endereco_entrega === 'object'
                        ? existing.endereco_entrega
                        : {};
                const currentMeta =
                    baseEndereco.infinitepay_checkout &&
                    typeof baseEndereco.infinitepay_checkout === 'object'
                        ? (baseEndereco.infinitepay_checkout as Record<string, unknown>)
                        : {};

                const nextEndereco = {
                    ...baseEndereco,
                    infinitepay_checkout: {
                        ...currentMeta,
                        last_check_status: attempt.status,
                        last_check_reason: attempt.reason,
                        last_checked_at: attempt.checkedAt,
                    },
                };

                await client
                    .from('pedidos')
                    .update({ endereco_entrega: nextEndereco })
                    .eq('codigo_pedido', orderNsu)
                    .eq('status_pagamento', 'pendente');
            } catch (error) {
                console.warn('[InfinitePay] Falha ao registrar auditoria de checagem:', error);
            }
        },
    };
}
