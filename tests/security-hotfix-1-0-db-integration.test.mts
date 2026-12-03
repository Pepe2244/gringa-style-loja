import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

interface LocalEnvConfig {
    apiUrl: string;
    anonKey: string;
    serviceRoleKey: string;
    pgContainer: string | null;
}

const HOMOLOG_DIR = path.resolve(process.cwd(), '..', 'gringa-merchant-homologacao');

function resolveLocalEnv(): LocalEnvConfig | null {
    const isolated = process.env.MERCHANT_RC_ISOLATED_QA === '1';
    const envUrl = process.env.HOMOLOG_SUPABASE_URL;
    const envAnon = process.env.HOMOLOG_SUPABASE_ANON_KEY;
    const envService = process.env.HOMOLOG_SUPABASE_SERVICE_ROLE_KEY;

    let apiUrl = envUrl || '';
    let anonKey = envAnon || '';
    let serviceRoleKey = envService || '';

    if (!isolated && (!apiUrl || !anonKey || !serviceRoleKey) && fs.existsSync(HOMOLOG_DIR)) {
        try {
            const raw = process.platform === 'win32'
                ? execFileSync('cmd.exe', ['/c', 'npx', 'supabase', 'status', '-o', 'json'], {
                    cwd: HOMOLOG_DIR,
                    encoding: 'utf8',
                    stdio: ['ignore', 'pipe', 'pipe'],
                })
                : execFileSync('npx', ['supabase', 'status', '-o', 'json'], {
                    cwd: HOMOLOG_DIR,
                    encoding: 'utf8',
                    stdio: ['ignore', 'pipe', 'pipe'],
                });
            const jsonStart = raw.indexOf('{');
            if (jsonStart >= 0) {
                const parsed = JSON.parse(raw.slice(jsonStart)) as {
                    API_URL?: string;
                    ANON_KEY?: string;
                    SERVICE_ROLE_KEY?: string;
                };
                apiUrl = apiUrl || parsed.API_URL || '';
                anonKey = anonKey || parsed.ANON_KEY || '';
                serviceRoleKey = serviceRoleKey || parsed.SERVICE_ROLE_KEY || '';
            }
        } catch {
            return null;
        }
    }

    if (!apiUrl || !anonKey || !serviceRoleKey) {
        return null;
    }

    if (isolated) {
        const pgContainer = process.env.MERCHANT_RC_PG_CONTAINER;
        if (!/^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/.test(apiUrl) ||
            (pgContainer !== 'gringa-merchant-rc-pg17-final' && pgContainer !== 'gringa-merchant-gate1-candidate' && pgContainer !== 'gringa-merchant-gate1-verify')) return null;
        return { apiUrl, anonKey, serviceRoleKey, pgContainer };
    }

    let pgContainer: string | null = null;
    try {
        const containerName = execFileSync(
            'docker',
            ['ps', '--filter', 'publish=54322', '--format', '{{.Names}}'],
            { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
        )
            .split(/\r?\n/)
            .map((line) => line.trim())
            .find(Boolean);
        pgContainer = containerName || null;
    } catch {
        pgContainer = null;
    }

    return { apiUrl, anonKey, serviceRoleKey, pgContainer };
}

function runPsql(pgContainer: string, sql: string): string {
    return execFileSync(
        'docker',
        ['exec', '-i', pgContainer, 'psql', '-U', 'postgres', '-d', 'postgres', '-t', '-A', '-v', 'ON_ERROR_STOP=1'],
        {
            input: sql,
            encoding: 'utf8',
            stdio: ['pipe', 'pipe', 'pipe'],
        }
    ).trim();
}

const localEnv = resolveLocalEnv();

test(
    'Security Hotfix 1.0 Integracao Real (Postgres 17.12 + PostgREST): permissoes, RLS, credenciais, RPCs, catalogo e concorrencia',
    { skip: !localEnv ? (process.env.MERCHANT_RC_ISOLATED_QA === '1'
        ? 'QA Merchant RC isolada de instâncias Supabase existentes.'
        : 'Ambiente Supabase local (porta 54321/54322) indisponivel.') : false },
    async () => {
        assert.ok(localEnv);
        const { apiUrl, anonKey, serviceRoleKey, pgContainer } = localEnv;

        const anonClient = createClient(apiUrl, anonKey, {
            auth: { autoRefreshToken: false, persistSession: false },
        });
        const serviceClient = createClient(apiUrl, serviceRoleKey, {
            auth: { autoRefreshToken: false, persistSession: false },
        });

        const testRunId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const testUserEmail = `sec_test_${testRunId}@example.invalid`;
        const testUserPassword = `SecTest!${testRunId}Aa1`;

        let testUserId: string | null = null;
        let authClient: SupabaseClient | null = null;

        let createdCategoryId: number | null = null;
        let createdProductId: number | null = null;
        let createdCampaignId: number | null = null;
        let createdConfigSiteId: number | null = null;
        const createdConfigKeys: string[] = [];
        let createdRaffleIds: number[] = [];
        const createdCouponIds: string[] = [];
        const createdNotificationIds: number[] = [];
        const createdPushSubEndpoints: string[] = [];
        const createdMetricDates: string[] = [];

        try {
            // ------------------------------------------------------------------
            // 1. Criar usuario autenticado comum real (nao-admin)
            // ------------------------------------------------------------------
            const { data: createdUser, error: createUserError } = await serviceClient.auth.admin.createUser({
                email: testUserEmail,
                password: testUserPassword,
                email_confirm: true,
            });
            assert.ifError(createUserError);
            assert.ok(createdUser.user?.id);
            testUserId = createdUser.user.id;

            const { data: signInData, error: signInError } = await anonClient.auth.signInWithPassword({
                email: testUserEmail,
                password: testUserPassword,
            });
            assert.ifError(signInError);
            assert.ok(signInData.session?.access_token);

            authClient = createClient(apiUrl, anonKey, {
                auth: { autoRefreshToken: false, persistSession: false },
                global: {
                    headers: {
                        Authorization: `Bearer ${signInData.session.access_token}`,
                    },
                },
            });

            // ------------------------------------------------------------------
            // 2. Criar dados ficticios exclusivamente para o teste
            // ------------------------------------------------------------------
            const { data: catData, error: catErr } = await serviceClient
                .from('categorias')
                .insert({ nome: `__sec_test_cat_${testRunId}` })
                .select('id')
                .single();
            assert.ifError(catErr);
            createdCategoryId = catData.id;

            const { data: prodData, error: prodErr } = await serviceClient
                .from('produtos')
                .insert({
                    nome: `__sec_test_prod_${testRunId}`,
                    slug: `sec-test-prod-${testRunId}`,
                    descricao: 'Produto ficticio de teste de seguranca',
                    preco: 199.9,
                    categoria_id: createdCategoryId,
                    em_estoque: true,
                    merchant_title: '__internal_merchant_title__',
                    custom_label_0: '__internal_label__',
                })
                .select('id')
                .single();
            assert.ifError(prodErr);
            createdProductId = prodData.id;

            const { data: campData, error: campErr } = await serviceClient
                .from('campanhas')
                .insert({
                    nome_campanha: `__sec_test_camp_${testRunId}`,
                    cor_fundo: '#000000',
                    cor_texto: '#ffffff',
                    cor_destaque: '#ffaa00',
                })
                .select('id')
                .single();
            assert.ifError(campErr);
            createdCampaignId = campData.id;

            const tempConfigSiteId = 999900 + Math.floor(Math.random() * 90);
            const { data: existingSiteCfg } = await serviceClient
                .from('configuracoes_site')
                .select('id')
                .eq('id', tempConfigSiteId)
                .maybeSingle();
            if (!existingSiteCfg) {
                const { error: cfgSiteErr } = await serviceClient.from('configuracoes_site').insert({
                    id: tempConfigSiteId,
                    campanha_ativa_id: createdCampaignId,
                    notificacoes_push_ativas: false,
                    cep_origem: '18207-185',
                    superfrete_token: 'FAKE_SUPERFRETE_TEST_TOKEN',
                    correios_usuario: 'FAKE_CORREIOS_USER',
                    correios_senha: 'FAKE_CORREIOS_PASSWORD',
                    frete_ativo: true,
                });
                assert.ifError(cfgSiteErr);
                createdConfigSiteId = tempConfigSiteId;
            }

            const { error: cfgErr } = await serviceClient.from('configuracoes').upsert(
                [
                    { chave: 'dias_novo', valor: '7', descricao: 'Teste publico' },
                    { chave: `__sec_private_cfg_${testRunId}`, valor: 'SECRET_CFG_VALUE', descricao: 'Privada' },
                ],
                { onConflict: 'chave' }
            );
            assert.ifError(cfgErr);
            createdConfigKeys.push(`__sec_private_cfg_${testRunId}`);

            // ------------------------------------------------------------------
            // 3. Validar leitura publica do catalogo (anon e authenticated comum)
            // ------------------------------------------------------------------
            for (const [roleLabel, client] of [
                ['anon', anonClient],
                ['authenticated', authClient],
            ] as const) {
                const prodRes = await client
                    .from('produtos')
                    .select('id, nome, slug, preco, em_estoque')
                    .eq('id', createdProductId)
                    .single();
                assert.ifError(prodRes.error);
                assert.equal(prodRes.data?.id, createdProductId);

                const catRes = await client.from('categorias').select('id, nome').eq('id', createdCategoryId).single();
                assert.ifError(catRes.error);

                const campRes = await client.from('campanhas').select('id, nome_campanha').eq('id', createdCampaignId).single();
                assert.ifError(campRes.error);

                const cfgPublicRes = await client.from('configuracoes').select('chave, valor');
                assert.ifError(cfgPublicRes.error);
                const keysReturned = (cfgPublicRes.data || []).map((row) => row.chave);
                assert.ok(keysReturned.includes('dias_novo'), `${roleLabel}: dias_novo deve ser legivel`);
                assert.equal(
                    keysReturned.includes(`__sec_private_cfg_${testRunId}`),
                    false,
                    `${roleLabel}: chave privada em configuracoes nao pode ser lida`
                );

                const siteViewRes = await client
                    .from('configuracoes_site_publica')
                    .select('*')
                    .eq('id', tempConfigSiteId)
                    .maybeSingle();
                assert.ifError(siteViewRes.error);
                assert.equal(siteViewRes.data?.campanha_ativa_id, createdCampaignId);
                assert.equal('superfrete_token' in (siteViewRes.data || {}), false);
                assert.equal('correios_usuario' in (siteViewRes.data || {}), false);
                assert.equal('correios_senha' in (siteViewRes.data || {}), false);

                // --------------------------------------------------------------
                // 4. Bloqueio de credenciais e colunas internas (anon e auth)
                // --------------------------------------------------------------
                const cfgStarRes = await client.from('configuracoes_site').select('*').limit(1);
                assert.ok(cfgStarRes.error, `${roleLabel}: SELECT * em configuracoes_site deve falhar`);

                for (const sensitiveCol of ['superfrete_token', 'correios_usuario', 'correios_senha', 'cep_origem']) {
                    const colRes = await client.from('configuracoes_site').select(sensitiveCol).limit(1);
                    assert.ok(colRes.error, `${roleLabel}: SELECT ${sensitiveCol} deve ser bloqueado`);
                }

                for (const internalProdCol of ['merchant_title', 'custom_label_0', 'merchant_enabled']) {
                    const pColRes = await client.from('produtos').select(internalProdCol).limit(1);
                    assert.ok(pColRes.error, `${roleLabel}: SELECT produtos.${internalProdCol} deve ser bloqueado`);
                }

                for (const prizePiiCol of ['vencedor_nome', 'vencedor_numero', 'vencedor_telefone']) {
                    const prColRes = await client.from('premios').select(prizePiiCol).limit(1);
                    assert.ok(prColRes.error, `${roleLabel}: SELECT premios.${prizePiiCol} deve ser bloqueado`);
                }

                // --------------------------------------------------------------
                // 5. Bloqueio total de leitura e escrita em tabelas privadas
                // --------------------------------------------------------------
                for (const privateTable of [
                    'cupons',
                    'participantes_rifa',
                    'pedidos',
                    'notificacoes_push_queue',
                    'push_subscriptions',
                    'analytics_sessions',
                    'analytics_events',
                    'analytics_daily_metrics',
                    'galeria_b2b',
                ]) {
                    const readRes = await client.from(privateTable).select('*').limit(1);
                    assert.ok(readRes.error, `${roleLabel}: leitura em ${privateTable} deve ser negada`);
                }

                // --------------------------------------------------------------
                // 6. Bloqueio de escrita em tabelas publicas/admin por anon e auth comum
                // --------------------------------------------------------------
                const writeProd = await client
                    .from('produtos')
                    .insert({ nome: 'Hack', slug: `hack-${testRunId}`, descricao: 'Hack', preco: 1 });
                assert.ok(writeProd.error, `${roleLabel}: INSERT em produtos deve ser bloqueado`);

                const updateProd = await client
                    .from('produtos')
                    .update({ preco: 0.01 })
                    .eq('id', createdProductId);
                assert.ok(updateProd.error, `${roleLabel}: UPDATE em produtos deve ser bloqueado`);

                const writeCamp = await client.from('campanhas').insert({ nome_campanha: 'Hack' });
                assert.ok(writeCamp.error, `${roleLabel}: INSERT em campanhas deve ser bloqueado`);

                const writeCat = await client.from('categorias').insert({ nome: `Hack-${testRunId}` });
                assert.ok(writeCat.error, `${roleLabel}: INSERT em categorias deve ser bloqueado`);

                const writeCfgSite = await client
                    .from('configuracoes_site')
                    .update({ campanha_ativa_id: null })
                    .eq('id', tempConfigSiteId);
                assert.ok(writeCfgSite.error, `${roleLabel}: UPDATE em configuracoes_site deve ser bloqueado`);

                const writeB2b = await client.from('b2b_assets').insert({ section: 'hero', url: 'https://example.invalid/x.jpg' });
                assert.ok(writeB2b.error, `${roleLabel}: INSERT em b2b_assets deve ser bloqueado`);

                const writeGaleria = await client.from('galeria_b2b').insert({ url: 'https://example.invalid/x.jpg' });
                assert.ok(writeGaleria.error, `${roleLabel}: INSERT em galeria_b2b deve ser bloqueado`);

                const writePush = await client.from('notificacoes_push_queue').insert({
                    titulo: 'Hack',
                    mensagem: 'Hack',
                    status: 'aprovado',
                });
                assert.ok(writePush.error, `${roleLabel}: INSERT em notificacoes_push_queue deve ser bloqueado`);

                // --------------------------------------------------------------
                // 7. Bloqueio de execucao das RPCs via PostgREST por anon e auth comum
                // --------------------------------------------------------------
                const blockedRpcs: Array<[string, Record<string, unknown>]> = [
                    ['admin_delete_raffle', { p_rifa_id: 999999 }],
                    ['admin_draw_raffle_winner', { p_rifa_id: 999999, p_premio_id: 999999 }],
                    ['admin_save_raffle_with_prizes', { p_raffle: {}, p_prizes: [] }],
                    ['admin_set_raffle_winner_by_number', { p_rifa_id: 999999, p_premio_id: 999999, p_numero: 1 }],
                    ['admin_update_participant_status', { p_rifa_id: 999999, p_participante_id: 999999, p_status: 'pago' }],
                    ['increment_coupon_usage', { p_codigo: 'FAKE' }],
                    [
                        'increment_daily_metrics',
                        { p_date: '2099-01-01', p_is_new_session: true, p_page_views: 1, p_duration: 10 },
                    ],
                    [
                        'reservar_numeros_rifa',
                        {
                            id_rifa_param: 999999,
                            numeros_escolhidos_param: [1],
                            nome_cliente_param: 'Teste Bloqueio',
                            telefone_param: '15999990000',
                        },
                    ],
                ];
                for (const [rpcName, params] of blockedRpcs) {
                    const rpcRes = await client.rpc(rpcName, params);
                    assert.ok(rpcRes.error, `${roleLabel}: RPC ${rpcName} deve ser bloqueada`);
                }

                // Funcao legada removida nao pode existir
                const reviewRpcRes = await client.rpc('inserir_review', {
                    p_produto_id: createdProductId,
                    p_nome_cliente: 'Hacker',
                    p_nota: 5,
                    p_comentario: 'Fake',
                });
                assert.ok(reviewRpcRes.error, `${roleLabel}: inserir_review nao deve existir`);
            }

            // ------------------------------------------------------------------
            // 8. Funcionamento completo via service_role (Rifas, Cupons, Analytics, Push)
            // ------------------------------------------------------------------
            const { data: savedRifaId, error: saveRifaErr } = await serviceClient.rpc('admin_save_raffle_with_prizes', {
                p_raffle: {
                    nome_premio: `__sec_test_rifa_${testRunId}`,
                    descricao: 'Rifa de teste homologacao',
                    preco_numero: 10,
                    total_numeros: 20,
                    status: 'ativa',
                },
                p_prizes: [
                    { descricao: '1o Premio Teste' },
                    { descricao: '2o Premio Teste' },
                ],
            });
            assert.ifError(saveRifaErr);
            assert.ok(typeof savedRifaId === 'number' && savedRifaId > 0);
            createdRaffleIds.push(savedRifaId);

            // Leitura publica de rifas e premios (apenas colunas permitidas)
            const publicRifaRes = await anonClient.from('rifas').select('id, nome_premio, status, total_numeros').eq('id', savedRifaId).single();
            assert.ifError(publicRifaRes.error);
            const publicPremioRes = await anonClient.from('premios').select('id, rifa_id, ordem, descricao, imagem_url').eq('rifa_id', savedRifaId);
            assert.ifError(publicPremioRes.error);
            assert.equal(publicPremioRes.data?.length, 2);

            // Reserva de numeros pelo backend autorizado
            const { data: res1, error: res1Err } = await serviceClient.rpc('reservar_numeros_rifa', {
                id_rifa_param: savedRifaId,
                numeros_escolhidos_param: [1, 2],
                nome_cliente_param: 'Cliente Ficticio 1',
                telefone_param: '15999991111',
            });
            assert.ifError(res1Err);
            const part1Id = Array.isArray(res1) ? res1[0]?.participante_id : (res1 as any)?.participante_id;
            assert.ok(Number(part1Id) > 0);

            // Aprovacao de pagamento pelo admin
            const { error: approveErr } = await serviceClient.rpc('admin_update_participant_status', {
                p_rifa_id: savedRifaId,
                p_participante_id: Number(part1Id),
                p_status: 'pago',
            });
            assert.ifError(approveErr);

            // Sorteio do 1o premio + definicao por numero da Loteria Federal no 2o premio
            const { data: prizesList } = await serviceClient
                .from('premios')
                .select('id, ordem')
                .eq('rifa_id', savedRifaId)
                .order('ordem');
            assert.equal(prizesList?.length, 2);

            const { data: drawRes, error: drawErr } = await serviceClient.rpc('admin_draw_raffle_winner', {
                p_rifa_id: savedRifaId,
                p_premio_id: prizesList![0].id,
            });
            assert.ifError(drawErr);
            assert.equal(drawRes?.raffle_finalized, false);
            assert.ok([1, 2].includes(Number(drawRes?.number)));

            const otherPaidNumber = Number(drawRes?.number) === 1 ? 2 : 1;
            const { data: manualDrawRes, error: manualDrawErr } = await serviceClient.rpc(
                'admin_set_raffle_winner_by_number',
                {
                    p_rifa_id: savedRifaId,
                    p_premio_id: prizesList![1].id,
                    p_numero: otherPaidNumber,
                }
            );
            assert.ifError(manualDrawErr);
            assert.equal(manualDrawRes?.raffle_finalized, true);

            // ------------------------------------------------------------------
            // 9. Concorrencia real com conexoes independentes (Rifa + Cupom)
            // ------------------------------------------------------------------
            const { data: concRifaId, error: concRifaErr } = await serviceClient.rpc('admin_save_raffle_with_prizes', {
                p_raffle: {
                    nome_premio: `__sec_conc_rifa_${testRunId}`,
                    descricao: 'Rifa teste concorrencia',
                    preco_numero: 15,
                    total_numeros: 10,
                    status: 'ativa',
                },
                p_prizes: [{ descricao: 'Premio Concorrencia' }],
            });
            assert.ifError(concRifaErr);
            createdRaffleIds.push(concRifaId);

            const clientA = createClient(apiUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } });
            const clientB = createClient(apiUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } });

            const [raceRifaA, raceRifaB] = await Promise.all([
                clientA.rpc('reservar_numeros_rifa', {
                    id_rifa_param: concRifaId,
                    numeros_escolhidos_param: [7],
                    nome_cliente_param: 'Concorrente A',
                    telefone_param: '15999992222',
                }),
                clientB.rpc('reservar_numeros_rifa', {
                    id_rifa_param: concRifaId,
                    numeros_escolhidos_param: [7],
                    nome_cliente_param: 'Concorrente B',
                    telefone_param: '15999993333',
                }),
            ]);
            const rifaSuccessCount = [raceRifaA, raceRifaB].filter((r) => !r.error).length;
            const rifaFailureCount = [raceRifaA, raceRifaB].filter((r) => Boolean(r.error)).length;
            assert.equal(rifaSuccessCount, 1, 'Apenas 1 reserva concorrente para o mesmo numero pode vencer');
            assert.equal(rifaFailureCount, 1, 'A segunda reserva concorrente para o mesmo numero deve falhar');

            // Cupom com limite_uso = 1 sob concorrencia
            const couponCode = `SECTEST_${testRunId.toUpperCase()}`;
            const { data: couponRow, error: couponInsertErr } = await serviceClient
                .from('cupons')
                .insert({
                    codigo: couponCode,
                    tipo_desconto: 'percentual',
                    valor_desconto: 10,
                    limite_uso: 1,
                    usos_atuais: 0,
                    ativo: true,
                })
                .select('id')
                .single();
            assert.ifError(couponInsertErr);
            createdCouponIds.push(couponRow.id);

            const [raceCouponA, raceCouponB] = await Promise.all([
                clientA.rpc('increment_coupon_usage', { p_codigo: couponCode }),
                clientB.rpc('increment_coupon_usage', { p_codigo: couponCode }),
            ]);
            assert.ifError(raceCouponA.error);
            assert.ifError(raceCouponB.error);
            const couponSuccessCount = [raceCouponA.data, raceCouponB.data].filter((d: any) => d?.success === true).length;
            const couponFailCount = [raceCouponA.data, raceCouponB.data].filter((d: any) => d?.success === false).length;
            assert.equal(couponSuccessCount, 1, 'Apenas 1 chamada concorrente deve incrementar cupom limite 1');
            assert.equal(couponFailCount, 1, 'A segunda chamada deve retornar limite atingido');

            // Analytics e Push Queue / Subscriptions pelo backend
            const metricDate = '2099-12-31';
            createdMetricDates.push(metricDate);
            const { error: metricErr } = await serviceClient.rpc('increment_daily_metrics', {
                p_date: metricDate,
                p_is_new_session: true,
                p_page_views: 2,
                p_duration: 1200,
                p_device_type: 'desktop',
                p_has_conversion: false,
                p_pages: ['/loja'],
            });
            assert.ifError(metricErr);

            const endpoint = `https://example.invalid/push/${testRunId}`;
            createdPushSubEndpoints.push(endpoint);
            const { error: subErr } = await serviceClient
                .from('push_subscriptions')
                .upsert({ endpoint, keys: { auth: 'abc', p256dh: 'def' }, user_agent: 'SecTest' }, { onConflict: 'endpoint' });
            assert.ifError(subErr);

            const { data: notifRow, error: notifErr } = await serviceClient
                .from('notificacoes_push_queue')
                .insert({ titulo: `__sec_notif_${testRunId}`, mensagem: 'Teste local sem trigger externo', status: 'rascunho' })
                .select('id')
                .single();
            assert.ifError(notifErr);
            createdNotificationIds.push(notifRow.id);

            // Exclusao atomica de rifa pelo admin
            for (const rid of [...createdRaffleIds]) {
                const { error: delErr } = await serviceClient.rpc('admin_delete_raffle', { p_rifa_id: rid });
                assert.ifError(delErr);
            }
            createdRaffleIds = [];

            // ------------------------------------------------------------------
            // 10. Verificacoes diretas no PostgreSQL 17.12 (defesa em profundidade)
            // ------------------------------------------------------------------
            if (pgContainer) {
                const anonPrivCount = runPsql(
                    pgContainer,
                    `SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                     WHERE n.nspname = 'public'
                       AND NOT EXISTS (
                           SELECT 1 FROM pg_depend d JOIN pg_extension e ON e.oid = d.refobjid
                           WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid
                             AND d.refclassid = 'pg_extension'::regclass AND d.deptype = 'e' AND e.extname = 'unaccent'
                       )
                       AND (
                           p.prorettype <> 'pg_catalog.trigger'::regtype
                           OR p.proname IN ('set_produtos_updated_at', 'set_merchant_3_updated_at')
                       )
                       AND (has_function_privilege('anon', p.oid, 'EXECUTE')
                         OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
                         OR has_function_privilege('public', p.oid, 'EXECUTE'));`
                );
                assert.equal(anonPrivCount, '0', 'Nenhuma função da aplicação no schema public permite EXECUTE a PUBLIC, anon ou authenticated');

                const triggerExists = runPsql(
                    pgContainer,
                    `SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
                     WHERE c.relname = 'notificacoes_push_queue' AND t.tgname = 'trigger_push_on_insert';`
                );
                assert.equal(triggerExists, '0', 'Trigger externo legado deve permanecer removido');

                // Simula invocacao direta da guarda interna SECURITY DEFINER com JWT claim de usuario comum
                const guardBlocked = runPsql(
                    pgContainer,
                    `DO $$
                     BEGIN
                         PERFORM set_config('request.jwt.claims', '{"role":"authenticated"}', true);
                         BEGIN
                             PERFORM public.admin_delete_raffle(1);
                             RAISE EXCEPTION 'Guarda falhou';
                         EXCEPTION
                             WHEN SQLSTATE '42501' THEN
                                 NULL;
                         END;
                     END $$;
                     SELECT 'GUARD_OK';`
                );
                assert.match(guardBlocked, /GUARD_OK/);
            }
        } finally {
            // Limpeza completa de todos os dados ficticios criados
            for (const rid of createdRaffleIds) {
                await serviceClient.rpc('admin_delete_raffle', { p_rifa_id: rid });
            }
            if (createdCouponIds.length > 0) {
                await serviceClient.from('cupons').delete().in('id', createdCouponIds);
            }
            if (createdNotificationIds.length > 0) {
                await serviceClient.from('notificacoes_push_queue').delete().in('id', createdNotificationIds);
            }
            if (createdPushSubEndpoints.length > 0) {
                await serviceClient.from('push_subscriptions').delete().in('endpoint', createdPushSubEndpoints);
            }
            for (const d of createdMetricDates) {
                await serviceClient.from('analytics_daily_metrics').delete().eq('date', d);
            }
            if (createdConfigKeys.length > 0) {
                await serviceClient.from('configuracoes').delete().in('chave', createdConfigKeys);
            }
            if (createdConfigSiteId !== null) {
                await serviceClient.from('configuracoes_site').delete().eq('id', createdConfigSiteId);
            }
            if (createdProductId !== null) {
                await serviceClient.from('produtos').delete().eq('id', createdProductId);
            }
            if (createdCategoryId !== null) {
                await serviceClient.from('categorias').delete().eq('id', createdCategoryId);
            }
            if (createdCampaignId !== null) {
                await serviceClient.from('campanhas').delete().eq('id', createdCampaignId);
            }
            if (testUserId) {
                await serviceClient.auth.admin.deleteUser(testUserId);
            }
        }
    }
);
