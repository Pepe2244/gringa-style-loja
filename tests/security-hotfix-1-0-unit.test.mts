import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

function readProjectFile(relPath: string): string {
    return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

test('Security Hotfix 1.0: checkout.ts nao exporta incrementCouponUsage como Server Action publica', () => {
    const src = readProjectFile('app/actions/checkout.ts');
    assert.equal(
        /export\s+(?:async\s+)?function\s+incrementCouponUsage\b/.test(src),
        false,
        'incrementCouponUsage nao pode ser exportada em arquivo use server'
    );
    assert.match(src, /async function incrementCouponUsageInternal\s*\(/);
});

test('Security Hotfix 1.0: campaign-service.ts usa view publica e nunca seleciona colunas privadas', () => {
    const src = readProjectFile('lib/campaign-service.ts');
    assert.match(src, /from\(['"]configuracoes_site_publica['"]\)/);
    assert.match(src, /select\(['"]campanha_ativa_id['"]\)/);
    assert.doesNotMatch(src, /superfrete_token|correios_usuario|correios_senha/);
});

test('Security Hotfix 1.0: CampaignManager.tsx nao consulta configuracoes_site diretamente no cliente', () => {
    const src = readProjectFile('components/admin/CampaignManager.tsx');
    assert.match(src, /getActiveCampaignConfig/);
    assert.doesNotMatch(src, /supabase\.from\(['"]configuracoes_site['"]\)/);
});

test('Security Hotfix 1.0: todas as Server Actions administrativas exigem autenticacao admin', () => {
    const adminDataSrc = readProjectFile('app/actions/admin-data.ts');
    const exportedFns = Array.from(
        adminDataSrc.matchAll(/export async function (\w+)\s*\([^)]*\)[^{]*\{([\s\S]*?)\n\}/g)
    );
    assert.ok(exportedFns.length >= 20, 'Esperado encontrar Server Actions em admin-data.ts');
    for (const match of exportedFns) {
        const fnName = match[1];
        const body = match[2];
        assert.ok(
            body.includes('runAdmin(') || body.includes('isAdminAuthenticated('),
            `Funcao exportada ${fnName} em admin-data.ts precisa exigir runAdmin ou isAdminAuthenticated`
        );
    }

    const rifaSrc = readProjectFile('app/actions/rifa.ts');
    for (const fnName of [
        'manageRaffle',
        'deleteRaffle',
        'toggleRaffleStatus',
        'drawWinner',
        'drawWinnerByFederalLottery',
    ]) {
        const fnRegex = new RegExp(`export async function ${fnName}\\b[\\s\\S]{0,300}?isAdminAuthenticated\\(\\)`);
        assert.match(rifaSrc, fnRegex, `${fnName} deve verificar isAdminAuthenticated()`);
    }

    const campanhaSrc = readProjectFile('app/actions/campanha.ts');
    assert.match(campanhaSrc, /revalidateCampaignCache[\s\S]{0,200}isAdminAuthenticated\(\)/);

    const produtosSrc = readProjectFile('app/actions/produtos.ts');
    assert.match(produtosSrc, /revalidateProductCache[\s\S]{0,200}isAdminAuthenticated\(\)/);
});

test('Security Hotfix 1.0: push subscribe e send-push suportam schema keys jsonb e comparacao constant-time', () => {
    const subscribeSrc = readProjectFile('app/api/push/subscribe/route.ts');
    assert.match(subscribeSrc, /keys:\s*\{\s*auth,\s*p256dh\s*\}/);

    const sendPushSrc = readProjectFile('supabase/functions/send-push/index.ts');
    assert.match(sendPushSrc, /constantTimeEqual/);
    assert.match(sendPushSrc, /sub\.keys\?\.auth/);
    assert.match(sendPushSrc, /sub\.keys\?\.p256dh/);
});

test('Security Hotfix 1.0: migration SQL nao contem segredos, nao toca schemas internos e blinda objetos criticos', () => {
    const migrationSql = readProjectFile('supabase/migrations/20261130120000_security_hotfix_1_0.sql');
    const rollbackSql = readProjectFile('supabase/rollbacks/20261130120000_security_hotfix_1_0_rollback.sql');

    for (const sql of [migrationSql, rollbackSql]) {
        assert.doesNotMatch(sql, /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
        assert.doesNotMatch(sql, /tsilaaurmpahookyanbe/i);
        assert.doesNotMatch(sql, /\b(?:ALTER|DROP|CREATE)\s+(?:TABLE|FUNCTION|VIEW|POLICY)\s+(?:auth|storage|realtime|supabase_functions|extensions|vault)\./i);
    }

    assert.match(migrationSql, /DROP TRIGGER IF EXISTS trigger_push_on_insert ON public\.notificacoes_push_queue;/);
    assert.match(migrationSql, /DROP FUNCTION IF EXISTS public\.inserir_review\(/);
    assert.match(migrationSql, /DROP FUNCTION IF EXISTS public\.reservar_numeros_rifa\(bigint,/);
    assert.match(migrationSql, /CREATE OR REPLACE VIEW public\.configuracoes_site_publica/);
    assert.match(migrationSql, /REVOKE ALL ON FUNCTION public\.admin_delete_raffle\(integer\) FROM PUBLIC, anon, authenticated;/);
    assert.match(migrationSql, /REVOKE ALL ON FUNCTION public\.admin_draw_raffle_winner\(integer, integer\) FROM PUBLIC, anon, authenticated;/);
    assert.match(migrationSql, /REVOKE ALL ON FUNCTION public\.admin_save_raffle_with_prizes\(jsonb, jsonb\) FROM PUBLIC, anon, authenticated;/);
    assert.match(migrationSql, /REVOKE ALL ON FUNCTION public\.admin_set_raffle_winner_by_number\(integer, integer, integer\) FROM PUBLIC, anon, authenticated;/);
    assert.match(migrationSql, /REVOKE ALL ON FUNCTION public\.admin_update_participant_status\(integer, integer, text\) FROM PUBLIC, anon, authenticated;/);
    assert.match(migrationSql, /REVOKE ALL ON FUNCTION public\.increment_coupon_usage\(text\) FROM PUBLIC, anon, authenticated;/);
    assert.match(migrationSql, /REVOKE ALL ON FUNCTION public\.increment_daily_metrics\(/);
    assert.match(migrationSql, /REVOKE ALL ON FUNCTION public\.reservar_numeros_rifa\(integer,/);
    assert.match(migrationSql, /REVOKE ALL ON FUNCTION public\.set_produtos_updated_at\(\) FROM PUBLIC, anon, authenticated;/);
});

test('Security Hotfix 1.0: script de auditoria de producao eh exclusivamente somente leitura', () => {
    const auditSql = readProjectFile('supabase/audits/security_hotfix_1_0_prod_readonly_audit.sql');
    const stripped = auditSql
        .replace(/--.*$/gm, '')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/'(?:''|[^'])*'/g, "''");

    assert.doesNotMatch(
        stripped,
        /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|GRANT|REVOKE|TRUNCATE|COMMENT\s+ON|COPY|CALL|DO\s+\$)\b/i,
        'O script de auditoria de producao nao pode conter comandos de escrita ou DDL'
    );
    assert.match(stripped, /\bSELECT\b/i);
});
