import { createHash, timingSafeEqual } from 'node:crypto';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';
import { executeOperation, parseOperation } from '@/lib/merchant-rc/operations';
import { canRunMerchantCron, merchantCronSecret, resolveMerchantCronOperation } from '@/lib/merchant-rc/schedule';
import { executeMerchantScheduledSlot } from '@/lib/merchant-rc/scheduler-store';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'no-store' };
const digest = (value: string) => createHash('sha256').update(value).digest();

export async function POST(request: Request) {
    if (!canRunMerchantCron(process.env)) {
        return Response.json({ success: false, error: 'Cron Merchant RC desativado.' }, { status: 503, headers });
    }
    const expected = merchantCronSecret(process.env);
    const provided = request.headers.get('authorization')?.match(/^Bearer ([^\s]{32,256})$/)?.[1];
    if (!expected || !provided || !timingSafeEqual(digest(expected), digest(provided))) {
        return Response.json({ success: false, error: 'Não autorizado.' }, { status: 401, headers });
    }
    let input: unknown;
    try {
        const text = await request.text();
        input = text.length <= 4096 ? JSON.parse(text) : null;
    } catch {
        input = null;
    }
    const scheduledAt = input && typeof input === 'object' && 'scheduledAt' in input ? input.scheduledAt : undefined;
    if (scheduledAt !== undefined) {
        const now = Date.now();
        if (typeof scheduledAt !== 'number' || !Number.isSafeInteger(scheduledAt) ||
            scheduledAt < now - 2 * 60 * 60 * 1000 || scheduledAt > now + 60_000) {
            return Response.json({ success: false, error: 'Horário inválido.' }, { status: 400, headers });
        }
        const scheduledOperation = parseOperation(resolveMerchantCronOperation(scheduledAt, process.env));
        if (!scheduledOperation) return Response.json({ success: true, data: { state: 'skipped' } }, { headers });
        try {
            const client = createSupabaseAdminClient();
            const slotAt = new Date(scheduledAt).toISOString();
            const data = await executeMerchantScheduledSlot(client, slotAt, scheduledOperation.task,
                () => executeOperation(client, scheduledOperation, 'cron', slotAt));
            return Response.json({ success: data.outcome, data }, { status: data.outcome ? 200 : 503, headers });
        } catch {
            return Response.json({ success: false, error: 'Falha operacional.' }, { status: 500, headers });
        }
    }
    const operation = parseOperation(input);
    if (!operation) return Response.json({ success: false, error: 'Operação inválida.' }, { status: 400, headers });
    try {
        return Response.json({ success: true, data: await executeOperation(createSupabaseAdminClient(), operation, 'cron') }, { headers });
    } catch {
        return Response.json({ success: false, error: 'Falha operacional.' }, { status: 500, headers });
    }
}
