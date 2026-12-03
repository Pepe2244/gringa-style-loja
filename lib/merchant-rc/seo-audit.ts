export interface CatalogSeoOffer {
    price: number;
    currency: string;
    availability: string;
}

interface AuditInput {
    origin: string;
    paths: readonly string[];
    catalog?: Readonly<Record<string, CatalogSeoOffer>>;
    fetchImpl?: typeof fetch;
}
type DiagnosticState = 'pass' | 'warning' | 'unknown';

const PUBLIC_PATH = /^\/(?:$|(?:loja|sobre|rifa|historico|gs-servicos-industriais|devolucao-e-reembolso|privacidade)\/?$|(?:produto|categoria)\/[a-z0-9-]{1,200}\/?$)/i;
const MAX_BODY_BYTES = 2_000_000;

function decodeMarkup(value: string): string {
    return value.replace(/&(?:amp|quot|lt|gt|apos|#39);/g, (entity) => ({
        '&amp;': '&', '&quot;': '"', '&lt;': '<', '&gt;': '>', '&apos;': "'", '&#39;': "'",
    })[entity] ?? entity);
}

function attributes(tag: string): Record<string, string> {
    const pairs = [...tag.matchAll(/([a-z][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/gi)];
    return Object.fromEntries(pairs.map(([, name, double, single, unquoted]) =>
        [name.toLowerCase(), decodeMarkup(double ?? single ?? unquoted)]));
}

function selectTags(html: string, name: 'link' | 'meta' | 'a'): Record<string, string>[] {
    return [...html.matchAll(new RegExp(`<${name}\\b(?:[^>"']|"[^"]*"|'[^']*')*>`, 'gi'))]
        .map(([tag]) => attributes(tag));
}

function strictUrl(raw: string, base: string): URL | null {
    try {
        const url = new URL(raw, base);
        return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url : null;
    } catch { return null; }
}

function pathName(url: URL): string { return url.pathname.replace(/\/+$/, '') || '/'; }

async function readPublicDocument(url: URL, fetchImpl: typeof fetch) {
    try {
        const response = await fetchImpl(url, {
            method: 'GET', redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(5000),
        });
        if (!response.ok || !response.body) {
            await response.body?.cancel().catch(() => undefined);
            return { response, body: null };
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let bytes = 0;
        let body = '';
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > MAX_BODY_BYTES) {
                await reader.cancel();
                return { response, body: null };
            }
            body += decoder.decode(value, { stream: true });
        }
        return { response, body: body + decoder.decode() };
    } catch { return { response: null, body: null }; }
}

function robotsAllows(text: string, path: string): boolean {
    const groups: Array<{ agents: string[]; rules: Array<{ allow: boolean; pattern: string }> }> = [];
    let group = { agents: [] as string[], rules: [] as Array<{ allow: boolean; pattern: string }> };
    groups.push(group);
    for (const line of text.split(/\r?\n/)) {
        const match = /^(user-agent|allow|disallow):\s*([^#]*)/i.exec(line.trim());
        if (!match) continue;
        const [, raw, content] = match;
        const section = raw.toLowerCase();
        const value = content.trim();
        if (section === 'user-agent') {
            if (group.rules.length) {
                group = { agents: [], rules: [] };
                groups.push(group);
            }
            group.agents.push(value.toLowerCase());
        } else if (value) group.rules.push({ allow: section === 'allow', pattern: value });
    }
    const exact = groups.filter((item) => item.agents.includes('googlebot'));
    const applicable = exact.length ? exact : groups.filter((item) => item.agents.includes('*'));
    const rules = applicable.flatMap((item) => item.rules).filter(({ pattern }) => {
        const end = pattern.endsWith('$');
        const source = (end ? pattern.slice(0, -1) : pattern)
            .split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*');
        return new RegExp(`^${source}${end ? '$' : ''}`).test(path);
    }).sort((left, right) => right.pattern.length - left.pattern.length || Number(right.allow) - Number(left.allow));
    return rules[0]?.allow ?? true;
}

function jsonLd(html: string) {
    const objects: Array<Record<string, unknown>> = [];
    let malformed = 0;
    for (const [, opening, body] of html.matchAll(/(<script\b[^>]*>)([\s\S]*?)<\/script>/gi)) {
        if (attributes(opening).type?.toLowerCase() !== 'application/ld+json') continue;
        try {
            const pending: unknown[] = [JSON.parse(body)];
            for (const entry of pending) {
                if (Array.isArray(entry)) pending.push(...entry);
                else if (entry && typeof entry === 'object') {
                    const record = entry as Record<string, unknown>;
                    objects.push(record);
                    if (Array.isArray(record['@graph'])) pending.push(...record['@graph']);
                }
            }
        } catch { malformed++; }
    }
    return { objects, malformed };
}

function normalizedOffer(price: unknown, currency: unknown, availability: unknown): CatalogSeoOffer | null {
    if ((typeof price !== 'string' && typeof price !== 'number') || !/^\d+(?:\.\d{1,2})?$/.test(String(price))
        || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency) || typeof availability !== 'string') return null;
    const state = availability.split('/').at(-1)?.replace(/[^a-z]/gi, '').toLowerCase();
    if (!state || !['instock', 'outofstock', 'preorder', 'backorder'].includes(state)) return null;
    const amount = Number(price);
    return Number.isSafeInteger(Math.round(amount * 100)) ? { price: amount, currency, availability: state } : null;
}

function readFeedOffers(body: string, origin: string) {
    const map = new Map<string, CatalogSeoOffer[]>();
    for (const [, item] of body.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
        const link = /<(?:g:)?link>([^<]*)<\/(?:g:)?link>/i.exec(item)?.[1];
        const target = link ? strictUrl(decodeMarkup(link.trim()), origin) : null;
        if (!target || target.origin !== origin || target.search || target.hash) continue;
        const amount = /<g:price>([\d.]+)\s+([A-Z]{3})<\/g:price>/i.exec(item);
        const promotion = /<g:sale_price>([\d.]+)\s+([A-Z]{3})<\/g:sale_price>/i.exec(item);
        let selected = amount;
        if (promotion) {
            const window = /<g:sale_price_effective_date>([^<]+)<\/g:sale_price_effective_date>/i.exec(item)?.[1].split('/');
            const now = Date.now();
            if (!window || (Date.parse(window[0]) <= now && now <= Date.parse(window[1]))) selected = promotion;
        }
        const offer = normalizedOffer(selected?.[1], selected?.[2], /<g:availability>([^<]+)<\/g:availability>/i.exec(item)?.[1]);
        if (!offer) continue;
        const path = pathName(target);
        map.set(path, [...(map.get(path) ?? []), offer]);
    }
    return map;
}

function sameOffer(left: CatalogSeoOffer | null, right: CatalogSeoOffer | null): DiagnosticState {
    if (!left || !right) return 'unknown';
    return left.price === right.price && left.currency === right.currency && left.availability === right.availability
        ? 'pass' : 'warning';
}

export async function auditStorefrontSeo(input: AuditInput) {
    const site = new URL(input.origin);
    if (site.protocol !== 'https:' || site.username || site.password || site.pathname !== '/' || site.search || site.hash) {
        throw new Error('invalid_storefront_origin');
    }
    const paths = [...new Set(input.paths)];
    if (!paths.length || paths.length > 12 || paths.some((path) => !PUBLIC_PATH.test(path))) throw new Error('invalid_audit_paths');
    const origin = site.origin;
    const fetchImpl = input.fetchImpl ?? fetch;
    const read = (path: string) => readPublicDocument(new URL(path, site), fetchImpl);
    const [sitemap, robots, feed] = await Promise.all(['/sitemap.xml', '/robots.txt', '/api/google-feed'].map(read));
    const sitemapUrls = new Set([...(sitemap.body ?? '').matchAll(/<loc>([^<]*)<\/loc>/gi)].map((match) => decodeMarkup(match[1].trim())));
    const validSitemap = /<urlset\b/i.test(sitemap.body ?? '');
    const validFeed = /<rss\b/i.test(feed.body ?? '');
    const feedOffers = readFeedOffers(feed.body ?? '', origin);
    const reports: Array<{
        path: string;
        httpStatus: number | null;
        sitemap: DiagnosticState;
        canonical: DiagnosticState;
        indexability: DiagnosticState;
        metadata: DiagnosticState;
        schema: DiagnosticState;
        catalogComparedToPage: DiagnosticState;
        catalogComparedToFeed: DiagnosticState;
        pageComparedToFeed: DiagnosticState;
        feedMatches: number;
        links: string[];
    }> = [];
    for (const path of paths) {
        const page = await read(path);
        const url = new URL(path, site);
        const html = page.body?.replace(/<!--[\s\S]*?-->/g, '') ?? '';
        const canonicals = selectTags(html, 'link').filter((item) => item.rel?.split(/\s+/).includes('canonical'));
        const canonical = canonicals.length === 1 && canonicals[0].href ? strictUrl(canonicals[0].href, url.href) : null;
        const tags = selectTags(html, 'meta');
        const robotsMeta = tags.filter((item) => ['robots', 'googlebot'].includes(item.name?.toLowerCase())).map((item) => item.content ?? '');
        const robotsHeader = page.response?.headers.get('x-robots-tag') ?? '';
        const declaredNoindex = [...robotsMeta, robotsHeader].some((tag) => /\b(?:noindex|none)\b/i.test(tag));
        const robotsAllowed = robots.body === null ? null : robotsAllows(robots.body, path);
        const schema = jsonLd(html);
        const product = schema.objects.find((item) => item['@type'] === 'Product' || (Array.isArray(item['@type']) && item['@type'].includes('Product')));
        const rawOffer = product?.offers as Record<string, unknown> | undefined;
        const pageOffer = rawOffer ? normalizedOffer(rawOffer.price, rawOffer.priceCurrency, rawOffer.availability) : null;
        const catalog = input.catalog?.[pathName(url)];
        const catalogOffer = catalog ? normalizedOffer(catalog.price, catalog.currency, catalog.availability) : null;
        const matchingFeed = feedOffers.get(pathName(url)) ?? [];
        const feedOffer = matchingFeed.length === 1 ? matchingFeed[0] : null;
        const links = new Set<string>();
        for (const tag of selectTags(html, 'a')) {
            const target = tag.href ? strictUrl(tag.href, url.href) : null;
            if (target?.origin === origin && PUBLIC_PATH.test(target.pathname) && pathName(target) !== pathName(url)) {
                links.add(pathName(target));
            }
        }
        reports.push({
            path, httpStatus: page.response?.status ?? null,
            sitemap: !validSitemap ? 'unknown' : sitemapUrls.has(url.href) ? 'pass' : 'warning',
            canonical: !html ? 'unknown' : canonical?.href === url.href ? 'pass' : 'warning',
            indexability: !html || robotsAllowed === null ? 'unknown' : declaredNoindex || !robotsAllowed ? 'warning' : 'pass',
            metadata: !html ? 'unknown' : /<title\b[^>]*>\s*[^<\s][^<]*<\/title>/i.test(html) && tags.some((meta) => meta.name === 'description' && meta.content?.trim()) ? 'pass' : 'warning',
            schema: !html ? 'unknown' : schema.malformed || (path.startsWith('/produto/') && (!product || !pageOffer)) ? 'warning' : 'pass',
            catalogComparedToPage: sameOffer(catalogOffer, pageOffer),
            catalogComparedToFeed: sameOffer(catalogOffer, feedOffer),
            pageComparedToFeed: sameOffer(pageOffer, feedOffer),
            feedMatches: matchingFeed.length,
            links: [...links].slice(0, 30),
        });
    }
    return {
        checkedAt: new Date().toISOString(), scope: 'storefront_observation', validation: 'local_schema_checks',
        site: { sitemapStatus: sitemap.response?.status ?? null, robotsStatus: robots.response?.status ?? null, feedStatus: feed.response?.status ?? null, validSitemap, validFeed },
        pages: reports.map(({ links, ...report }) => ({
            ...report, links,
            incomingFromAuditedPages: reports.filter((other) => other.links.includes(report.path.replace(/\/+$/, '') || '/')).length,
        })),
    };
}
