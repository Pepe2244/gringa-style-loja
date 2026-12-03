import { Suspense } from "react";
import type { Metadata } from "next";
import GoogleAnalyticsOptimized from "@/components/GoogleAnalyticsOptimized";
import "./fonts.css";
import "./globals.css";
import Header from "@/components/Header";
import Footer from "@/components/Footer";
import { ToastProvider } from "@/context/ToastContext";
import CampaignBannerServer from "@/components/CampaignBannerServer";
import CookieConsent from "@/components/CookieConsent";
import AnalyticsLoader from "@/components/AnalyticsLoader";
import AdvancedAnalytics from "@/components/AdvancedAnalytics";
import ErrorBoundary from "@/components/ErrorBoundary";
import {
  LocalBusinessSchema,
  WebSiteSchema,
  OrganizationSchema,
} from "@/components/SEO/StructuredData";
import ScrollToTop from "@/components/ScrollToTop";
import PWAManager from "@/components/PWAManager";
import { siteConfig } from "@/lib/site-config";
import { resolveMerchantRcFlags } from "@/lib/merchant-rc/flags";

export const metadata: Metadata = {
  metadataBase: new URL(siteConfig.appUrl),
  title: {
    default: "Gringa Style | Máscaras de Solda Personalizadas e Acessórios TIG",
    template: "%s | Gringa Style",
  },
  description:
    "Máscaras de solda personalizadas em fibra de vidro, EPIs e acessórios para soldagem TIG/MIG. Envio para todo o Brasil, PIX e até 12x no cartão.",
  keywords: [
    "máscara de solda personalizada",
    "máscara de solda tig",
    "epi soldador",
    "fibra de vidro",
    "solda mig",
    "gringa style",
    "acessórios de solda",
    "boné soldador",
    "botina soldador",
    "tocha solda",
  ],
  openGraph: {
    title: "Gringa Style | Máscaras de Solda Personalizadas",
    description: "Estilo e proteção para soldadores profissionais.",
    url: siteConfig.appUrl,
    siteName: "Gringa Style",
    images: [{ url: new URL("/imagens/logo_gringa_style.png", siteConfig.appUrl).toString(), width: 800, height: 600 }],
    locale: "pt_BR",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Gringa Style",
    description: "Máscaras de solda personalizadas e acessórios para TIG.",
    images: [new URL("/imagens/logo_gringa_style.png", siteConfig.appUrl).toString()],
  },
  manifest: "/site.webmanifest",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/favicon.svg", type: "image/svg+xml" },
      { url: "/favicon-96x96.png", type: "image/png", sizes: "96x96" },
    ],
    apple: [
      { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
  },
  verification: {
    other: {
      'p:domain_verify': 'd00b84f06db1659fd65d46ee153d5415',
    },
  },
  robots: {
    index: true,
    follow: true,
    nocache: false,
    googleBot: {
      index: true,
      follow: true,
      'max-video-preview': -1,
      'max-image-preview': 'large',
      'max-snippet': -1,
    },
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // SEGURANÇA: Extração da URL do Supabase via Env Var
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  let supabaseOrigin = "";

  if (supabaseUrl) {
    try {
      supabaseOrigin = new URL(supabaseUrl).origin;
    } catch (e) {
      console.error("Invalid NEXT_PUBLIC_SUPABASE_URL");
    }
  }

  return (
    <html lang="pt-BR" suppressHydrationWarning>
      <head>
        {/* Preload das fontes críticas (elimina atraso no caminho crítico de renderização) */}
        <link
          rel="preload"
          href="/fonts/roboto-400-latin.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        <link
          rel="preload"
          href="/fonts/teko-700-latin.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />

        <link rel="dns-prefetch" href="https://www.googletagmanager.com" />
        <link rel="dns-prefetch" href="https://analytics.google.com" />
        <link rel="dns-prefetch" href="https://stats.g.doubleclick.net" />
        <link rel="dns-prefetch" href="https://pub-564d2f4b7a4d46f0a354513cc782519c.r2.dev" />
        {/* Preload dinâmico do banco de dados */}
        {supabaseOrigin && (
          <>
            <link
              rel="preconnect"
              href={supabaseOrigin}
              crossOrigin="anonymous"
            />
            <link rel="dns-prefetch" href={supabaseOrigin} />
          </>
        )}
      </head>
      <body className="antialiased">
        <GoogleAnalyticsOptimized gaId={siteConfig.analytics.gaId} merchantFunnelEnabled={resolveMerchantRcFlags().conversions} />
        <LocalBusinessSchema />
        <WebSiteSchema />
        <OrganizationSchema />

        <ToastProvider>
          <ErrorBoundary>
            <div className="flex flex-col min-h-screen">
              <a
                href="#main-content"
                className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-[10000] focus:px-4 focus:py-2.5 focus:rounded-lg focus:bg-[var(--cor-destaque)] focus:text-black focus:font-bold focus:shadow-xl"
              >
                Pular para o conteúdo principal
              </a>
              <Header />
              <Suspense fallback={null}>
                <CampaignBannerServer />
              </Suspense>
              <main id="main-content" tabIndex={-1} className="flex-grow focus:outline-none">{children}</main>

              <CookieConsent />
              <AnalyticsLoader />
              <Suspense fallback={null}>
                <AdvancedAnalytics gaTrackingId={siteConfig.analytics.gaId} />
              </Suspense>

              <Footer />
              <ScrollToTop />
              <PWAManager />
            </div>
          </ErrorBoundary>
        </ToastProvider>
      </body>
    </html>
  );
}
