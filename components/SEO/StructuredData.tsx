import React from 'react';
import { siteConfig } from '@/lib/site-config';
import { getCanonicalProductSlug } from '@/utils/slugify';
import { type ActiveCampaignForPricing } from '@/lib/checkout-pricing';
import {
  type MerchantProductInput,
  type ShippingPolicyRecord,
} from '@/lib/merchant';
import {
  buildProductJsonLd as buildMerchantProductJsonLd,
  type MerchantSchemaProductInput,
} from '@/lib/merchant-schema';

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

function buildProductJsonLd(
  product: ProductData,
  options?: {
    referenceDate?: string;
    activeCampaign?: ActiveCampaignForPricing | null;
    shippingPolicy?: ShippingPolicyRecord | null;
    now?: number;
    includeContextAndId?: boolean;
  }
) {
  return buildMerchantProductJsonLd(product as MerchantSchemaProductInput, {
    siteUrl: SITE_URL,
    referenceDate: options?.referenceDate,
    activeCampaign: options?.activeCampaign,
    shippingPolicy: options?.shippingPolicy,
    now: options?.now,
    includeContextAndId: options?.includeContextAndId,
  });
}

export const ProductSchema = ({
  product,
  referenceDate,
  activeCampaign,
  shippingPolicy,
}: {
  product: ProductData;
  referenceDate?: string;
  activeCampaign?: ActiveCampaignForPricing | null;
  shippingPolicy?: ShippingPolicyRecord | null;
}) => {
  const schema = buildProductJsonLd(product, {
    referenceDate,
    activeCampaign,
    shippingPolicy,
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
