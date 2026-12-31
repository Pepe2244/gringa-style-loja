import type { Metadata } from 'next';
import Link from 'next/link';
import { buildCanonicalUrl } from '@/lib/site-config';
import { ShieldCheck, Flame, Eye, Wrench, HelpCircle, ArrowRight } from 'lucide-react';

export const metadata: Metadata = {
  title: 'Guias Técnicos e Dúvidas sobre Equipamentos de Solda',
  description:
    'Guias práticos para soldadores: como escolher máscara de solda personalizada, camisa retardante a chamas, lente passiva Oudopanda 1/1/1/1 vs automática e cabo ergonômico para tocha TIG.',
  alternates: {
    canonical: buildCanonicalUrl('/guias'),
  },
  openGraph: {
    title: 'Guias Técnicos e Dúvidas | Gringa Style',
    description:
      'Tudo o que você precisa saber sobre máscaras personalizadas, camisas retardantes a chamas, lentes Oudopanda 1/1/1/1 e acessórios para tocha TIG.',
    url: buildCanonicalUrl('/guias'),
    type: 'website',
  },
};

const FAQS = [
  {
    question: 'Qual a diferença entre a lente passiva Oudopanda 1/1/1/1 e uma lente automática?',
    answer:
      'A lente passiva Oudopanda classe óptica 1/1/1/1 oferece nitidez superior, sem distorção, sem depender de bateria e com tonalidade fixa confiável para soldagem TIG e eletrodo contínuo. Já a lente automática escurece ao detectar o arco elétrico, facilitando o ponteamento e trabalhos intermitentes.',
  },
  {
    question: 'A máscara de solda personalizada de couro legítimo e fibra de vidro é resistente para uso industrial?',
    answer:
      'Sim. As máscaras personalizadas da Gringa Style combinam casco resistente ao calor e respingos com acabamento em couro legítimo e edições customizadas (caveira, estilo americana e artes exclusivas), mantendo leveza e ergonomia para longas jornadas de soldagem.',
  },
  {
    question: 'Por que usar camisa de soldador manga longa em tecido retardante a chamas?',
    answer:
      'O tecido retardante a chamas (FR) foi desenvolvido para autoextinguir ao contato com fagulhas e respingos de solda, além de bloquear radiação UV do arco elétrico. A modelagem manga longa protege braços e antebraços sem comprometer a mobilidade.',
  },
  {
    question: 'Quais as vantagens de personalizar a tocha TIG com cabo de madeira anatômico?',
    answer:
      'O cabo de madeira anatômico melhora a empunhadura, reduz a fadiga da mão em cordões longos e oferece maior isolamento térmico e estabilidade no controle da poça de fusão em processos TIG de alta precisão.',
  },
];

const GUIDES = [
  {
    id: 'mascara-de-solda-personalizada',
    icon: ShieldCheck,
    eyebrow: 'Proteção & Identidade',
    title: 'Máscara de solda personalizada',
    description:
      'Descubra como escolher entre couro legítimo e fibra de vidro nas edições custom, caveira e estilo americana — unindo proteção térmica contra respingos, leveza para o dia a dia e estilo autêntico na oficina ou na obra.',
    highlights: [
      'Couro legítimo para proteção flexível contra respingos e calor em posições difíceis.',
      'Fibra de vidro de alta resistência para maior durabilidade em ambientes industriais severos.',
      'Edições customizadas (caveira, estilo americana e artes exclusivas) com padrão profissional.',
    ],
    categoryLink: { href: '/categoria/mascaras', label: 'Ver todas as Máscaras de Solda' },
    productLink: {
      href: '/produto/mascara-de-solda-personalizada-gringa-style-couro-legitimo-alta-performance',
      label: 'Ver Máscara em Couro Legítimo',
    },
  },
  {
    id: 'camisa-de-soldador-retardante-a-chamas',
    icon: Flame,
    eyebrow: 'Vestuário Técnico FR',
    title: 'Camisa de soldador manga longa retardante a chamas',
    description:
      'A camisa de soldador manga longa em tecido retardante a chamas é essencial para proteger o tronco e os braços contra fagulhas, respingos incandescentes e radiação ultravioleta gerada pelo arco elétrico.',
    highlights: [
      'Tecido retardante a chamas que ajuda a impedir a propagação do fogo em caso de contato com fagulhas.',
      'Cobertura completa dos braços com conforto térmico e liberdade de movimento.',
      'Ideal para soldagem TIG, MIG/MAG, eletrodo revestido e serviços de caldeiraria.',
    ],
    categoryLink: { href: '/categoria/camisas', label: 'Ver todas as Camisas e Vestuário' },
    productLink: {
      href: '/produto/camisa-de-soldador-gringa-style-manga-longa-tecido-retardante-a-chamas',
      label: 'Ver Camisa Retardante a Chamas',
    },
  },
  {
    id: 'lente-passiva-oudopanda-vs-automatica',
    icon: Eye,
    eyebrow: 'Visão & Precisão',
    title: 'Lente de solda passiva Oudopanda 1/1/1/1 vs lente automática',
    description:
      'Entenda quando vale mais a pena investir em uma lente passiva classe óptica 1/1/1/1 e quando a lente automática traz mais praticidade para a sua rotina de soldagem.',
    highlights: [
      'Oudopanda 1/1/1/1 (Passiva): máxima nitidez, zero distorção, sem baterias e tonalidade estável para cordões longos.',
      'Lente Automática: ideal para ponteamento rápido e soldagem intermitente com frequentes paradas.',
      'Classificação óptica 1/1/1/1: maior conforto visual e menor fadiga ocular durante o turno.',
    ],
    categoryLink: { href: '/categoria/lentes', label: 'Ver todas as Lentes de Solda' },
    productLink: {
      href: '/produto/lente-de-solda-passiva-oudopanda-classe-optica-1-1-1-1-profissional',
      label: 'Ver Lente Oudopanda 1/1/1/1',
    },
  },
  {
    id: 'tocha-tig-personalizada-acessorios',
    icon: Wrench,
    eyebrow: 'Performance TIG',
    title: 'Tocha TIG personalizada, cabo ergonômico e acessórios',
    description:
      'Pequenos upgrades na sua tocha TIG fazem grande diferença na estabilidade do arco e no acabamento do cordão. Veja como o cabo anatômico e os acessórios certos elevam o seu controle.',
    highlights: [
      'Cabo de madeira anatômico com pegada firme para reduzir a fadiga em soldagens de precisão.',
      'Melhor controle térmico e ergonomia em tubulações e peças de alto valor agregado.',
      'Compatibilidade com configurações profissionais para oficinas e campo.',
    ],
    categoryLink: { href: '/categoria/acessorios', label: 'Ver Acessórios e Tochas TIG' },
    productLink: {
      href: '/produto/cabo-de-madeira-anatomico-para-tocha-tig-gringa-style',
      label: 'Ver Cabo de Madeira Anatômico',
    },
  },
];

export default function GuiasPage() {
  const faqSchema = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: FAQS.map((faq) => ({
      '@type': 'Question',
      name: faq.question,
      acceptedAnswer: {
        '@type': 'Answer',
        text: faq.answer,
      },
    })),
  };

  return (
    <div className="w-full min-h-screen overflow-x-clip bg-[#0c0c0d] text-neutral-100 py-10 sm:py-14 px-4 sm:px-6 lg:px-8">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqSchema) }}
      />

      <div className="w-full max-w-5xl mx-auto space-y-10 sm:space-y-12">
        <header className="text-center space-y-4 border-b border-white/10 pb-10">
          <p className="text-xs font-semibold uppercase tracking-[0.25em] text-[var(--cor-destaque,#ff6a00)]">
            Conteúdo Técnico &amp; Dúvidas Frequentes
          </p>
          <h1
            className="text-3xl sm:text-5xl font-bold tracking-tight text-white"
            style={{ fontFamily: 'var(--fonte-titulos)' }}
          >
            Guias de Equipamentos para Soldadores
          </h1>
          <p className="text-neutral-400 max-w-2xl mx-auto text-sm sm:text-base leading-relaxed">
            Orientações práticas para escolher máscaras de solda personalizadas, vestuário retardante a chamas,
            lentes de alta nitidez e acessórios profissionais para tocha TIG.
          </p>
        </header>

        <section className="grid grid-cols-1 gap-8">
          {GUIDES.map((guide) => {
            const Icon = guide.icon;
            return (
              <article
                key={guide.id}
                id={guide.id}
                className="w-full overflow-hidden rounded-xl border border-white/10 bg-[#141416] p-5 sm:p-8 space-y-5 hover:border-white/20 transition-colors"
              >
                <div className="flex items-start gap-3 sm:gap-4">
                  <div className="p-2.5 sm:p-3 rounded-lg bg-[var(--cor-destaque,#ff6a00)]/10 text-[var(--cor-destaque,#ff6a00)] border border-[var(--cor-destaque,#ff6a00)]/20 flex-shrink-0">
                    <Icon className="w-5 h-5 sm:w-6 sm:h-6" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-xs font-semibold uppercase tracking-widest text-neutral-400">
                      {guide.eyebrow}
                    </p>
                    <h2
                      className="text-xl sm:text-2xl font-bold text-white break-words"
                      style={{ fontFamily: 'var(--fonte-titulos)' }}
                    >
                      {guide.title}
                    </h2>
                  </div>
                </div>

                <p className="text-neutral-300 leading-relaxed text-sm sm:text-base break-words">
                  {guide.description}
                </p>

                <ul className="space-y-2 text-sm text-neutral-300 list-disc list-inside break-words">
                  {guide.highlights.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>

                <div className="flex flex-col sm:flex-row sm:flex-wrap gap-3 pt-2">
                  <Link
                    href={guide.productLink.href}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--cor-destaque,#ff6a00)] !text-black font-bold text-xs uppercase tracking-wider hover:opacity-90 transition-opacity"
                  >
                    {guide.productLink.label}
                    <ArrowRight className="w-4 h-4 flex-shrink-0" />
                  </Link>
                  <Link
                    href={guide.categoryLink.href}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-white/15 !text-white font-semibold text-xs uppercase tracking-wider hover:bg-white/5 transition-colors"
                  >
                    {guide.categoryLink.label}
                  </Link>
                </div>
              </article>
            );
          })}
        </section>

        <section className="rounded-xl border border-white/10 bg-[#141416] p-6 sm:p-8 space-y-6">
          <div className="flex items-center gap-3">
            <HelpCircle className="w-6 h-6 text-[var(--cor-destaque,#ff6a00)]" />
            <h2
              className="text-2xl font-bold text-white"
              style={{ fontFamily: 'var(--fonte-titulos)' }}
            >
              Perguntas Frequentes (FAQ)
            </h2>
          </div>

          <div className="divide-y divide-white/10">
            {FAQS.map((faq) => (
              <div key={faq.question} className="py-5 first:pt-0 last:pb-0 space-y-2">
                <h3 className="text-base sm:text-lg font-semibold text-white">
                  {faq.question}
                </h3>
                <p className="text-sm sm:text-base text-neutral-300 leading-relaxed">
                  {faq.answer}
                </p>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
