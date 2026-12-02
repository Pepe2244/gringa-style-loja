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

test('Security Hotfix 1.0 RC: nao altera papel supabase_admin e preserva notificacoes/inscricoes historicas', () => {
    const migrationSql = readProjectFile('supabase/migrations/20261130120000_security_hotfix_1_0.sql');
    const stripped = migrationSql
        .replace(/--.*$/gm, '')
        .replace(/\/\*[\s\S]*?\*\//g, '');

    assert.doesNotMatch(
        stripped,
        /ALTER\s+DEFAULT\s+PRIVILEGES\s+FOR\s+ROLE\s+supabase_admin/i,
        'Nao deve tentar alterar default privileges do papel gerenciado supabase_admin'
    );
    assert.match(
        stripped,
        /ALTER\s+DEFAULT\s+PRIVILEGES\s+FOR\s+ROLE\s+postgres\s+IN\s+SCHEMA\s+public/i,
        'Deve manter endurecimento de default privileges para postgres'
    );
    assert.doesNotMatch(
        stripped,
        /\b(DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?|UPDATE)\s+(?:public\.)?(notificacoes_push_queue|push_subscriptions)\b/i,
        'Nao deve remover nem alterar registros historicos de notificacoes ou inscricoes push'
    );
});

test('Security Hotfix 1.0 RC: rollback eh seguro, nao restaura trigger/credenciais/realtime e blinda RPCs', () => {
    const rollbackSql = readProjectFile('supabase/rollbacks/20261130120000_security_hotfix_1_0_rollback.sql');
    const stripped = rollbackSql
        .replace(/--.*$/gm, '')
        .replace(/\/\*[\s\S]*?\*\//g, '');

    assert.doesNotMatch(
        stripped,
        /\bCREATE\s+(?:OR\s+REPLACE\s+)?TRIGGER\s+trigger_push_on_insert\b/i,
        'Rollback nunca pode recriar trigger_push_on_insert'
    );
    assert.doesNotMatch(
        stripped,
        /\bGRANT\s+SELECT\b[\s\S]*?\b(superfrete_token|correios_usuario|correios_senha)\b/i,
        'Rollback nunca pode expor colunas de credenciais em configuracoes_site'
    );
    assert.doesNotMatch(
        stripped,
        /\bALTER\s+PUBLICATION\s+supabase_realtime\s+ADD\b[\s\S]*?\bparticipantes_rifa\b/i,
        'Rollback nao deve reexpor participantes_rifa na publicacao supabase_realtime'
    );
    assert.doesNotMatch(
        stripped,
        /\b(DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?|UPDATE)\s+(?:public\.)?(notificacoes_push_queue|push_subscriptions)\b/i,
        'Rollback nao deve modificar nem remover notificacoes/inscricoes historicas'
    );

    for (const fnSig of [
        'public\\.admin_delete_raffle\\(integer\\)',
        'public\\.admin_draw_raffle_winner\\(integer,\\s*integer\\)',
        'public\\.admin_set_raffle_winner_by_number\\(integer,\\s*integer,\\s*integer\\)',
        'public\\.admin_update_participant_status\\(integer,\\s*integer,\\s*text\\)',
    ]) {
        assert.match(
            stripped,
            new RegExp(`REVOKE\\s+ALL\\s+ON\\s+FUNCTION\\s+${fnSig}\\s+FROM\\s+PUBLIC,\\s*anon,\\s*authenticated;`, 'i'),
            `Rollback deve revogar EXECUTE de PUBLIC/anon/authenticated em ${fnSig}`
        );
        assert.match(
            stripped,
            new RegExp(`GRANT\\s+EXECUTE\\s+ON\\s+FUNCTION\\s+${fnSig}\\s+TO\\s+service_role;`, 'i'),
            `Rollback deve conceder EXECUTE exclusivamente a service_role em ${fnSig}`
        );
    }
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

test('Security Hardening 1.1: Hotfix SQL aplica timeouts, revoga colunas/EXECUTE global, suporta pausada e protege premios sorteados', () => {
    const migrationSql = readProjectFile('supabase/migrations/20261130120000_security_hotfix_1_0.sql');
    const rollbackSql = readProjectFile('supabase/rollbacks/20261130120000_security_hotfix_1_0_rollback.sql');

    assert.match(migrationSql, /SET LOCAL lock_timeout = '5s';/);
    assert.match(migrationSql, /SET LOCAL statement_timeout = '30s';/);
    assert.match(migrationSql, /ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;/);
    assert.match(migrationSql, /REVOKE ALL \(%s\) ON TABLE public\.%I FROM PUBLIC, anon, authenticated/);
    assert.match(migrationSql, /rifas_status_check[\s\S]*?'pausada'/);
    assert.match(migrationSql, /Não é possível remover um prêmio que já possui vencedor sorteado/);
    assert.match(migrationSql, /Não é possível cancelar um participante cujo número já foi sorteado em um prêmio/);
    assert.match(migrationSql, /O número % já foi sorteado em outro prêmio desta rifa/);
    assert.match(migrationSql, /Número % fora do intervalo da rifa/);

    assert.match(rollbackSql, /SET LOCAL lock_timeout = '5s';/);
    assert.match(rollbackSql, /SET LOCAL statement_timeout = '30s';/);
    assert.doesNotMatch(rollbackSql, /RESET search_path/i);
    assert.doesNotMatch(rollbackSql, /timezone\('utc'::text,\s*now\(\)\)/i);
});
