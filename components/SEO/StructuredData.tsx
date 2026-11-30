import React from 'react';
import { siteConfig } from '@/lib/site-config';
import { getCanonicalProductSlug } from '@/utils/slugify';
import { isProductPromoActive, type ActiveCampaignForPricing } from '@/lib/checkout-pricing';
import {
  cleanMerchantText,
  resolveMerchantOffer,
  type MerchantProductInput,
  type ResolvedMerchantOffer,
} from '@/lib/merchant';

/**
 * MOTOR DE DADOS ESTRUTURADOS - GRINGA STYLE
 * Gera JSON-LD estrito para o Google Search Console e Merchant Center.
 */

interface Question {
  q: string;
  a: string;
}

interface BreadcrumbItem {
  name: string;
  url: string;
}

const SITE_URL = siteConfig.appUrl;
const PHONE = `+${siteConfig.contact.whatsapp}`;

const decodeHtmlEntities = (text: string): string => {
  return text
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ');
};

const cleanText = (text?: string): string => {
  if (!text) return '';
  return decodeHtmlEntities(text.replace(/<[^>]*>?/gm, ''))
    .replace(/\s+/g, ' ')
    .trim();
};

const safeJsonStringify = (data: unknown): string => {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e');
};

// 1. LocalBusiness: Valida que a Gringa Style é uma empresa real com endereço e contato
export const LocalBusinessSchema = () => {
  const schema = {
    "@context": "https://schema.org",
    "@type": "Store",
    "@id": `${SITE_URL}/#store`,
    "name": "Gringa Style",
    "url": SITE_URL,
    "logo": `${SITE_URL}/imagens/logo_gringa_style.png`,
    "image": `${SITE_URL}/imagens/logo_gringa_style.png`,
    "description": "Equipamentos de alta performance para soldadores profissionais. Máscaras personalizadas em fibra de vidro, tochas e vestuário.",
    "telephone": PHONE,
    "email": "contato@gringastylebr.com.br",
    "address": {
      "@type": "PostalAddress",
      "streetAddress": "Rua Judith Carolinelli Vilaça, 505",
      "addressLocality": "Itapetininga",
      "addressRegion": "SP",
      "postalCode": "18208-450",
      "addressCountry": "BR"
    },
    "geo": {
      "@type": "GeoCoordinates",
      "latitude": -23.5917,
      "longitude": -48.0531
    },
    "priceRange": "$$",
    "openingHoursSpecification": [
      {
        "@type": "OpeningHoursSpecification",
        "dayOfWeek": ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
        "opens": "09:00",
        "closes": "17:00"
      }
    ],
    "sameAs": [
      "https://www.instagram.com/gringastyle_br"
    ]
  };

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: safeJsonStringify(schema) }}
    />
  );
};

// 2. WebSite: Habilita busca interna e autoridade de domínio no Google
export const WebSiteSchema = () => {
  const schema = {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": `${SITE_URL}/#website`,
    "name": "Gringa Style",
    "url": SITE_URL,
    "potentialAction": {
      "@type": "SearchAction",
      "target": `${SITE_URL}/busca?q={search_term_string}`,
      "query-input": "required name=search_term_string"
    }
  };

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: safeJsonStringify(schema) }}
    />
  );
};

// 3. FAQ: Para exibir acordeões de perguntas frequentes na SERP
export const FAQSchema = ({ questions }: { questions: Question[] }) => {
  const schema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    "mainEntity": questions.map(item => ({
      "@type": "Question",
      "name": item.q,
      "acceptedAnswer": {
        "@type": "Answer",
        "text": cleanText(item.a)
      }
    }))
  };

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: safeJsonStringify(schema) }}
    />
  );
};

// 4. Organization: Autoridade institucional e canais de contato
export const OrganizationSchema = () => {
  const schema = {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": `${SITE_URL}/#organization`,
    "name": "Gringa Style",
    "url": SITE_URL,
    "logo": `${SITE_URL}/imagens/logo_gringa_style.png`,
    "image": `${SITE_URL}/imagens/logo_gringa_style.png`,
    "description": "Equipamentos profissionais para soldadores exigentes. Máscaras personalizadas, vestuário streetwear e acessórios de solda.",
    "telephone": PHONE,
    "email": "contato@gringastylebr.com.br",
    "address": {
      "@type": "PostalAddress",
      "streetAddress": "Rua Judith Carolinelli Vilaça, 505",
      "addressLocality": "Itapetininga",
      "addressRegion": "SP",
      "postalCode": "18208-450",
      "addressCountry": "BR"
    },
    "sameAs": [
      "https://www.instagram.com/gringastyle_br"
    ],
    "contactPoint": {
      "@type": "ContactPoint",
      "contactType": "customer service",
      "telephone": PHONE,
      "email": "contato@gringastylebr.com.br",
      "availableLanguage": ["Portuguese"]
    }
  };

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: safeJsonStringify(schema) }}
    />
  );
};

const DEFAULT_VALID_FROM = '2026-01-01';
const DEFAULT_PRICE_VALID_UNTIL = '2027-12-31';

const formatUtcDate = (date: Date): string => date.toISOString().split('T')[0];

const resolveOfferDates = (dateInput?: string | null): { validFrom: string; priceValidUntil: string } => {
  if (!dateInput) {
    return {
      validFrom: DEFAULT_VALID_FROM,
      priceValidUntil: DEFAULT_PRICE_VALID_UNTIL,
    };
  }

  const parsed = new Date(dateInput);
  if (Number.isNaN(parsed.getTime())) {
    return {
      validFrom: DEFAULT_VALID_FROM,
      priceValidUntil: DEFAULT_PRICE_VALID_UNTIL,
    };
  }

  const validFrom = formatUtcDate(parsed);
  const until = new Date(Date.UTC(parsed.getUTCFullYear() + 1, parsed.getUTCMonth(), parsed.getUTCDate()));
  const untilStr = formatUtcDate(until);

  return {
    validFrom,
    priceValidUntil: untilStr < DEFAULT_PRICE_VALID_UNTIL ? DEFAULT_PRICE_VALID_UNTIL : untilStr,
  };
};

const resolveFutureUtcDate = (dateInput?: string | null, now = Date.now()): string | null => {
  if (!dateInput) return null;
  const parsed = new Date(dateInput);
  if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= now) return null;
  return formatUtcDate(parsed);
};

// 5. Product: Schema dinâmico com Rich Snippets completos
export interface ProductData extends Omit<MerchantProductInput, 'variants'> {
  id: number;
  nome: string;
  descricao?: string | null;
  preco: number;
  variants?: any;
  created_at?: string | null;
  updated_at?: string | null;
}

const buildShippingDetails = (
  minHandlingTime: number,
  maxHandlingTime: number,
  shippingPrice: string
) => ({
  '@type': 'OfferShippingDetails',
  'shippingRate': {
    '@type': 'MonetaryAmount',
    'value': shippingPrice,
    'currency': 'BRL'
  },
  'shippingDestination': {
    '@type': 'DefinedRegion',
    'addressCountry': 'BR'
  },
  'deliveryTime': {
    '@type': 'ShippingDeliveryTime',
    'handlingTime': {
      '@type': 'QuantitativeValue',
      'minValue': minHandlingTime,
      'maxValue': maxHandlingTime,
      'unitCode': 'd'
    },
    'transitTime': {
      '@type': 'QuantitativeValue',
      'minValue': 3,
      'maxValue': 8,
      'unitCode': 'd'
    }
  }
});

const buildMerchantReturnPolicy = () => ({
  '@type': 'MerchantReturnPolicy',
  'applicableCountry': 'BR',
  'returnPolicyCategory': 'https://schema.org/MerchantReturnFiniteReturnWindow',
  'merchantReturnDays': 7,
  'returnMethod': 'https://schema.org/ReturnByMail',
  'returnFees': 'https://schema.org/FreeReturn',
  'merchantReturnLink': `${SITE_URL}/devolucao-e-reembolso`
});

const buildSellerOrganization = () => ({
  '@type': 'Organization',
  'name': 'Gringa Style',
  'url': SITE_URL
});

function resolveSchemaPriceValidUntil(
  product: Pick<ProductData, 'preco_promocional' | 'inicio_promocao' | 'fim_promocao' | 'created_at' | 'updated_at'>,
  resolved: ResolvedMerchantOffer,
  referenceDate: string | undefined,
  activeCampaign: ActiveCampaignForPricing | null | undefined,
  now: number
): { validFrom: string; priceValidUntil: string } {
  const baseDates = resolveOfferDates(
    referenceDate || product.updated_at || product.created_at
  );

  if (resolved.salePrice === null) {
    return baseDates;
  }

  const rawPromo =
    product.preco_promocional !== null && product.preco_promocional !== undefined
      ? Number(product.preco_promocional)
      : null;

  const productPromoIsWinning =
    rawPromo !== null &&
    Number.isFinite(rawPromo) &&
    isProductPromoActive(
      {
        preco: resolved.regularPrice,
        preco_promocional: rawPromo,
        inicio_promocao: product.inicio_promocao ?? null,
        fim_promocao: product.fim_promocao ?? null,
      },
      now
    ) &&
    rawPromo <= resolved.effectivePrice;

  const promoEnd = productPromoIsWinning
    ? resolveFutureUtcDate(product.fim_promocao, now) ?? resolveFutureUtcDate(activeCampaign?.data_fim, now)
    : resolveFutureUtcDate(activeCampaign?.data_fim, now) ?? resolveFutureUtcDate(product.fim_promocao, now);

  return {
    validFrom: baseDates.validFrom,
    priceValidUntil: promoEnd ?? baseDates.priceValidUntil,
  };
}

function buildProductJsonLd(
  product: ProductData,
  options?: {
    referenceDate?: string;
    activeCampaign?: ActiveCampaignForPricing | null;
    now?: number;
    includeContextAndId?: boolean;
  }
) {
  const now = options?.now ?? Date.now();
  const resolved = resolveMerchantOffer(product as MerchantProductInput, {
    siteUrl: SITE_URL,
    activeCampaign: options?.activeCampaign,
    now,
  });

  const images = resolved.imageLink
    ? [resolved.imageLink, ...resolved.additionalImageLinks]
    : [`${SITE_URL}/imagens/logo_gringa_style.png`];

  const { validFrom, priceValidUntil } = resolveSchemaPriceValidUntil(
    product,
    resolved,
    options?.referenceDate,
    options?.activeCampaign,
    now
  );

  const effectivePriceStr = resolved.effectivePrice.toFixed(2);
  const regularPriceStr = resolved.regularPrice.toFixed(2);

  const offer: Record<string, unknown> = {
    '@type': 'Offer',
    'url': resolved.link,
    'priceCurrency': 'BRL',
    'price': effectivePriceStr,
    'itemCondition': resolved.conditionSchemaOrg,
    'availability': resolved.availabilitySchemaOrg,
    'validFrom': validFrom,
    'priceValidUntil': priceValidUntil,
    'hasMerchantReturnPolicy': buildMerchantReturnPolicy(),
    'shippingDetails': buildShippingDetails(
      resolved.minHandlingTime,
      resolved.maxHandlingTime,
      resolved.estimatedShippingPrice.toFixed(2)
    ),
    'seller': buildSellerOrganization(),
    ...(resolved.salePrice !== null
      ? {
          'priceSpecification': [
            {
              '@type': 'UnitPriceSpecification',
              'price': regularPriceStr,
              'priceCurrency': 'BRL',
              'priceType': 'https://schema.org/ListPrice'
            },
            {
              '@type': 'UnitPriceSpecification',
              'price': effectivePriceStr,
              'priceCurrency': 'BRL',
              'priceType': 'https://schema.org/SalePrice'
            }
          ]
        }
      : {})
  };

  const descriptionText =
    cleanMerchantText(product.merchant_description) ||
    cleanText(product.descricao ?? undefined) ||
    `Compre ${resolved.title} com qualidade profissional e envio para todo o Brasil na Gringa Style.`;

  const gtinProps: Record<string, string> = {};
  if (resolved.gtin && resolved.identifierExists === 'yes') {
    if (resolved.gtin.length === 13) {
      gtinProps.gtin13 = resolved.gtin;
    } else {
      gtinProps.gtin = resolved.gtin;
    }
  }

  return {
    ...(options?.includeContextAndId
      ? {
          '@context': 'https://schema.org',
          '@id': `${resolved.link}#product`,
        }
      : {}),
    '@type': 'Product',
    'name': resolved.title,
    'description': descriptionText,
    'image': images.length === 1 && !options?.includeContextAndId ? images[0] : images,
    'url': resolved.link,
    'sku': resolved.id,
    'category': resolved.schemaCategory,
    ...(resolved.brand ? { brand: { '@type': 'Brand', name: resolved.brand } } : {}),
    ...(resolved.manufacturer ? { manufacturer: { '@type': 'Organization', name: resolved.manufacturer } } : {}),
    ...(resolved.mpn && resolved.identifierExists === 'yes' ? { mpn: resolved.mpn } : {}),
    ...gtinProps,
    ...(resolved.color ? { color: resolved.color } : {}),
    ...(resolved.size ? { size: resolved.size } : {}),
    ...(resolved.material ? { material: resolved.material } : {}),
    'offers': offer,
  };
}

export const ProductSchema = ({
  product,
  referenceDate,
  activeCampaign,
}: {
  product: ProductData;
  referenceDate?: string;
  activeCampaign?: ActiveCampaignForPricing | null;
}) => {
  const schema = buildProductJsonLd(product, {
    referenceDate,
    activeCampaign,
    includeContextAndId: true,
  });

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: safeJsonStringify(schema) }}
    />
  );
};

// 6. ItemList: Para vitrines, categorias e páginas de busca
export interface ItemListProduct extends Omit<MerchantProductInput, 'variants'> {
  id: number;
  nome: string;
  descricao?: string | null;
  preco: number;
  variants?: any;
  created_at?: string | null;
  updated_at?: string | null;
}

export const ItemListSchema = ({
  products,
  pageUrl,
  name,
  referenceDate,
  activeCampaign,
}: {
  products: ItemListProduct[];
  pageUrl: string;
  name?: string;
  referenceDate?: string;
  activeCampaign?: ActiveCampaignForPricing | null;
}) => {
  const listItems = products.slice(0, 20).map((product, index) => ({
    '@type': 'ListItem',
    position: index + 1,
    item: buildProductJsonLd(product, {
      referenceDate,
      activeCampaign,
      includeContextAndId: false,
    }),
  }));

  const schema = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    'name': name || 'Catálogo de Produtos | Gringa Style',
    'numberOfItems': listItems.length,
    'itemListElement': listItems,
    'url': pageUrl.startsWith('http') ? pageUrl : `${SITE_URL}${pageUrl}`
  };

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: safeJsonStringify(schema) }}
    />
  );
};

// 7. Breadcrumb: Navegação hierárquica na SERP
export const BreadcrumbSchema = ({ items }: { items: BreadcrumbItem[] }) => {
  const schema = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    "itemListElement": items.map((item, index) => ({
      "@type": "ListItem",
      "position": index + 1,
      "name": item.name,
      "item": item.url.startsWith('http') ? item.url : `${SITE_URL}${item.url}`
    }))
  };

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: safeJsonStringify(schema) }}
    />
  );
};

// 8. WebPage: Schema para páginas institucionais
interface WebPageData {
  name: string;
  description: string;
  url: string;
}

export const WebPageSchema = ({ page }: { page: WebPageData }) => {
  const schema = {
    "@context": "https://schema.org",
    "@type": "WebPage",
    "name": page.name,
    "description": cleanText(page.description),
    "url": page.url.startsWith('http') ? page.url : `${SITE_URL}${page.url}`,
    "isPartOf": {
      "@type": "WebSite",
      "name": "Gringa Style",
      "url": SITE_URL
    },
    "publisher": {
      "@type": "Organization",
      "name": "Gringa Style"
    }
  };

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: safeJsonStringify(schema) }}
    />
  );
};

// 9. CollectionPage: Schema para páginas de categoria e listagens
interface CollectionPageData {
  name: string;
  description: string;
  url: string;
  products?: ItemListProduct[];
}

export const CollectionPageSchema = ({ page }: { page: CollectionPageData }) => {
  const items = (page.products || []).slice(0, 20).map((product, index) => ({
    "@type": "ListItem",
    "position": index + 1,
    "name": cleanText(product.nome),
    "url": `${SITE_URL}/produto/${getCanonicalProductSlug(product)}`
  }));

  const schema: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    "name": page.name,
    "description": cleanText(page.description),
    "url": page.url.startsWith('http') ? page.url : `${SITE_URL}${page.url}`,
    "isPartOf": {
      "@type": "WebSite",
      "name": "Gringa Style",
      "url": SITE_URL
    },
    "publisher": {
      "@type": "Organization",
      "name": "Gringa Style",
      "url": SITE_URL
    },
    "mainEntity": {
      "@type": "ItemList",
      "name": page.name,
      "numberOfItems": items.length,
      "itemListElement": items
    }
  };

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: safeJsonStringify(schema) }}
    />
  );
};

// 10. Article: Schema para páginas institucionais com conteúdo editorial ou história
interface ArticleData {
  headline: string;
  description: string;
  url: string;
  datePublished?: string;
  dateModified?: string;
  image?: string;
}

export const ArticleSchema = ({
  article,
  referenceDate,
}: {
  article: ArticleData;
  referenceDate?: string;
}) => {
  const datePublished = article.datePublished || "2026-01-01T00:00:00+00:00";
  const dateModified = article.dateModified || referenceDate || datePublished;

  const schema = {
    "@context": "https://schema.org",
    "@type": "Article",
    "mainEntityOfPage": {
      "@type": "WebPage",
      "@id": article.url.startsWith('http') ? article.url : `${SITE_URL}${article.url}`
    },
    "headline": article.headline,
    "description": cleanText(article.description),
    "image": article.image || `${SITE_URL}/imagens/logo_gringa_style.webp`,
    "datePublished": datePublished,
    "dateModified": dateModified,
    "author": {
      "@type": "Organization",
      "name": "Gringa Style",
      "url": SITE_URL
    },
    "publisher": {
      "@type": "Organization",
      "name": "Gringa Style",
      "logo": {
        "@type": "ImageObject",
        "url": `${SITE_URL}/imagens/logo_gringa_style.webp`
      }
    }
  };

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: safeJsonStringify(schema) }}
    />
  );
};
