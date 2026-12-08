import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { cleanMerchantText, formatMerchantImageUrl } from '../lib/merchant.ts';
import { MERCHANT_VALIDATED_VARIANT_PRODUCT_IDS } from '../lib/merchant-xml.ts';
import {
    getUniqueVisualVariantKeys,
    isSizeOnlyVariantType,
    resolveVariantImageUrl,
    type VariantWithOptionalImages,
} from '../utils/variantSelection.ts';

dotenv.config({ path: '.env.local', quiet: true });

interface AuditProductRow {
    id: number;
    nome: string;
    size: string | null;
    color: string | null;
    variants: VariantWithOptionalImages | null;
    media_urls: string[] | null;
    imagens: string[] | null;
}

function escapeHtml(raw: string): string {
    return raw
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

async function main() {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!supabaseUrl || !key) {
        throw new Error('Variáveis Supabase ausentes em .env.local.');
    }

    const db = createClient(supabaseUrl, key, {
        auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data, error } = await db
        .from('produtos')
        .select('id, nome, size, color, variants, media_urls, imagens')
        .in('id', [...MERCHANT_VALIDATED_VARIANT_PRODUCT_IDS])
        .order('id', { ascending: true });

    if (error) throw error;

    const rows = (data || []) as unknown as AuditProductRow[];
    const sizeOnlyProducts: Array<{ id: number; nome: string; opcoes: number }> = [];
    const visualAudit: Array<{
        id: number;
        nome: string;
        tipo: string;
        totalOptions: number;
        visualKeys: string[];
        mappedKeys: Array<{ key: string; url: string }>;
        pendingKeys: string[];
        galleryPhotos: string[];
        note: string | null;
    }> = [];

    for (const row of rows) {
        const tipo = cleanMerchantText(row.variants?.tipo);
        const rawOptions = Array.isArray(row.variants?.opcoes)
            ? row.variants.opcoes.map((o) => cleanMerchantText(String(o ?? ''))).filter(Boolean)
            : [];

        if (isSizeOnlyVariantType(tipo)) {
            sizeOnlyProducts.push({ id: row.id, nome: row.nome, opcoes: rawOptions.length });
            continue;
        }

        const rawMedia =
            Array.isArray(row.media_urls) && row.media_urls.length > 0
                ? row.media_urls
                : Array.isArray(row.imagens)
                  ? row.imagens
                  : [];
        const galleryPhotos = Array.from(
            new Set(
                rawMedia
                    .map((url) => formatMerchantImageUrl(url))
                    .filter((url): url is string => Boolean(url))
            )
        );

        const visualKeys = getUniqueVisualVariantKeys(row.variants);
        const mappedKeys: Array<{ key: string; url: string }> = [];
        const pendingKeys: string[] = [];

        for (const vKey of visualKeys) {
            const mapped = resolveVariantImageUrl(row.variants, vKey);
            if (mapped) {
                mappedKeys.push({ key: vKey, url: mapped });
            } else {
                pendingKeys.push(vKey);
            }
        }

        let note: string | null = null;
        if (galleryPhotos.length < visualKeys.length) {
            note = `Galeria possui apenas ${galleryPhotos.length} foto(s) para ${visualKeys.length} opções visuais (${visualKeys.length - galleryPhotos.length} foto(s) ainda precisam ser enviadas).`;
        }

        visualAudit.push({
            id: row.id,
            nome: row.nome,
            tipo,
            totalOptions: rawOptions.length,
            visualKeys,
            mappedKeys,
            pendingKeys,
            galleryPhotos,
            note,
        });
    }

    const totalPending = visualAudit.reduce((acc, item) => acc + item.pendingKeys.length, 0);
    const totalVisualKeys = visualAudit.reduce((acc, item) => acc + item.visualKeys.length, 0);

    const htmlSections = visualAudit
        .map((item) => {
            const pendingHtml = item.pendingKeys.map((k) => `<li><code>${escapeHtml(k)}</code></li>`).join('');
            const photosHtml = item.galleryPhotos
                .map(
                    (url, idx) => `
                <figure style="margin:0;border:1px solid #333;border-radius:8px;padding:6px;background:#141414;text-align:center;">
                    <img src="${escapeHtml(url)}" alt="ID ${item.id} Foto #${idx + 1}" style="width:120px;height:120px;object-fit:cover;border-radius:4px;display:block;margin:0 auto 6px;" />
                    <figcaption style="font-size:12px;color:#fbbf24;font-weight:700;">Foto #${idx + 1}</figcaption>
                </figure>`
                )
                .join('');

            return `
        <section style="margin-bottom:28px;padding:16px;border:1px solid #2b2b2b;border-radius:10px;background:#101010;">
            <h2 style="margin:0 0 6px;font-size:18px;color:#fff;">#${item.id} — ${escapeHtml(item.nome)}</h2>
            <p style="margin:0 0 10px;font-size:13px;color:#aaa;">Tipo: <strong>${escapeHtml(item.tipo)}</strong> | Opções visuais pendentes: <strong>${item.pendingKeys.length}/${item.visualKeys.length}</strong> | Fotos na galeria: <strong>${item.galleryPhotos.length}</strong></p>
            ${item.note ? `<p style="margin:0 0 10px;padding:8px 10px;background:#2a1b05;border:1px solid #f59e0b;border-radius:6px;color:#fbbf24;font-size:13px;">${escapeHtml(item.note)}</p>` : ''}
            <div style="margin-bottom:12px;">
                <strong style="font-size:13px;color:#e5e7eb;">Opções sem correspondência confirmada:</strong>
                <ul style="margin:6px 0 0;padding-left:20px;color:#f3f4f6;">${pendingHtml}</ul>
            </div>
            <div>
                <strong style="font-size:13px;color:#e5e7eb;">Miniaturas existentes na galeria:</strong>
                <div style="display:flex;flex-wrap:wrap;gap:10px;margin-top:8px;">${photosHtml}</div>
            </div>
        </section>`;
        })
        .join('\n');

    const htmlDoc = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<title>Auditoria de Fotos por Opção Visual — Gringa Style</title>
</head>
<body style="background:#080808;color:#eee;font-family:system-ui,sans-serif;max-width:1100px;margin:24px auto;padding:0 16px;">
    <h1>Fotos Pendentes por Opção Visual (${totalPending}/${totalVisualKeys} sem vínculo)</h1>
    <p style="color:#aaa;">Nenhuma foto foi associada automaticamente pela ordem da galeria. Use os números <strong>Foto #N</strong> abaixo ou o seletor no painel admin.</p>
    ${htmlSections}
</body>
</html>`;

    const tempDir = path.resolve('.temp');
    fs.mkdirSync(tempDir, { recursive: true });
    const htmlPath = path.join(tempDir, 'variant-images-pending.html');
    fs.writeFileSync(htmlPath, htmlDoc, 'utf8');

    console.log('=== Auditoria de Fotos por Opção Visual ===');
    console.log(
        `Grupos apenas de tamanho (usam foto principal): ${sizeOnlyProducts.map((p) => `#${p.id} (${p.opcoes} tamanhos)`).join(', ')}`
    );
    console.log(`Grupos visuais pendentes: ${totalPending}/${totalVisualKeys} opções sem vínculo confirmado`);
    console.log(`Página visual com miniaturas: ${path.relative(process.cwd(), htmlPath)}`);
    console.log(JSON.stringify(visualAudit, null, 2));
}

main().catch((err) => {
    console.error('Erro na auditoria de imagens de variantes:', err);
    process.exit(1);
});
