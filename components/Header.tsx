'use client';

import { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { usePathname } from 'next/navigation';
import { ShoppingCart, Heart, Menu, X } from 'lucide-react';
import { useCartStore } from '@/store/useCartStore';
import { useWishlistStore } from '@/store/useWishlistStore';
import { supabase } from '@/lib/supabase';

export default function Header() {
    const [isMenuOpen, setIsMenuOpen] = useState(false);
    const pathname = usePathname();
    const totalItems = useCartStore(state => state.totalItems());
    const wishlistItems = useWishlistStore(state => state.items) || [];
    const wishlistCount = wishlistItems.length;

    // Determine the context based on the pathname
    const isPortal = pathname === '/';
    const isServices = pathname.startsWith('/gs-servicos-industriais') || pathname.startsWith('/soldas-especiais');
    const isStore = !isPortal && !isServices;

    const [mounted, setMounted] = useState(false);
    const [hasActiveRaffles, setHasActiveRaffles] = useState(false);
    const [isBouncing, setIsBouncing] = useState(false);
    const prevItemsRef = useRef(totalItems);

    useEffect(() => {
        if (mounted && totalItems > prevItemsRef.current) {
            setIsBouncing(true);
            const timer = setTimeout(() => setIsBouncing(false), 300);
            return () => clearTimeout(timer);
        }
        prevItemsRef.current = totalItems;
    }, [totalItems, mounted]);

    useEffect(() => {
        setMounted(true);
        // Na home e páginas B2B o link de rifas não é exibido no menu; evita puxar o bundle do Supabase
        if (isPortal || isServices) return;

        let isSubscribed = true;
        const checkActiveRaffles = async () => {
            try {
                const { count } = await supabase
                    .from('rifas')
                    .select('*', { count: 'exact', head: true })
                    .eq('status', 'ativa');

                if (isSubscribed) {
                    setHasActiveRaffles(count !== null && count > 0);
                }
            } catch {
                // Silencioso em caso de erro de rede
            }
        };

        const timer = setTimeout(checkActiveRaffles, 1500);
        return () => {
            isSubscribed = false;
            clearTimeout(timer);
        };
    }, [isPortal, isServices]);

    const toggleMenu = () => {
        setIsMenuOpen(!isMenuOpen);
    };

    const closeMenu = () => {
        setIsMenuOpen(false);
    };

    // Função inteligente para lidar com scroll na mesma página
    const handleNavClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
        const href = e.currentTarget.getAttribute('href');
        if (!href) return;

        let targetPath = href;
        let targetHash = '';

        if (href.includes('#')) {
            const parts = href.split('#');
            targetPath = parts[0];
            targetHash = parts[1];
        }

        if (targetPath === '') {
            targetPath = pathname;
        }

        // Se o destino for a própria página em que o usuário está
        if (pathname === targetPath) {
            e.preventDefault();

            if (targetHash) {
                // Rolar para a seção específica com compensação do Header
                const element = document.getElementById(targetHash);
                if (element) {
                    const headerOffset = 100; // Altura do seu header fixo
                    const elementPosition = element.getBoundingClientRect().top;
                    const offsetPosition = elementPosition + window.scrollY - headerOffset;

                    window.scrollTo({
                        top: offsetPosition,
                        behavior: "smooth"
                    });
                }
            } else {
                // Rolar para o topo da página suavemente
                window.scrollTo({ top: 0, behavior: 'smooth' });
            }
            closeMenu();
        } else {
            // Se for pra outra página, deixa o Next.js fazer o trabalho normal
            closeMenu();
        }
    };

    const isActive = (path: string) => pathname === path ? 'ativo active' : '';

    // Determine the contextual "Home" link
    let homeLink = '/';
    if (isStore) {
        homeLink = '/loja';
    } else if (isServices) {
        homeLink = '/gs-servicos-industriais';
    }

    return (
        <>
            <header className="cabecalho !sticky !top-0 !z-50 !w-full !bg-black/80 !backdrop-blur-md !border-b !border-white/5" style={{ position: 'sticky', top: 0, zIndex: 50 }}>
            <div className="container !relative flex items-center justify-between">
                {/* Contextual Logo Link */}
                <Link
                    href={homeLink}
                    className={`logo ${isServices ? '!items-center !h-auto !m-0' : ''}`}
                    onClick={handleNavClick}
                    style={{ display: 'flex', alignItems: 'center', flexShrink: '0', textDecoration: 'none', zIndex: 51, position: 'relative' }}
                >
                    <Image
                        src={isServices ? '/imagens/logo_gs_servicos_industriais_v2.webp' : '/imagens/logo_gringa_style.webp'}
                        alt={isServices ? 'GS Soluções Industriais' : 'Gringa Style Logo'}
                        width={isServices ? 72 : 125}
                        height={isServices ? 72 : 125}
                        priority
                        className={isServices ? '!w-[72px] !h-[72px] !object-contain' : undefined}
                        style={
                            isServices
                                ? { width: '72px', height: '72px', maxWidth: 'none', objectFit: 'contain' }
                                : { width: '125px', height: '125px', maxWidth: 'none', objectFit: 'contain' }
                        }
                    />
                </Link>

                <nav
                    id="menu-navegacao"
                    className={`navegacao ${isMenuOpen ? 'menu-aberto !absolute !top-full !left-0 !w-full !flex !flex-col !bg-black/80 !backdrop-blur-md !py-4 !gap-3 !border-t !border-white/10 !shadow-2xl' : 'hidden md:flex'}`}
                    style={isMenuOpen ? { zIndex: 49 } : {}}
                >
                    {/* Contextual "Início" Link */}
                    <Link href={homeLink} className={`nav-item ${isActive(homeLink)}`} onClick={handleNavClick}>Início</Link>

                    {isPortal ? (
                        <>
                            <Link href="/loja" className="nav-item" onClick={handleNavClick}>Loja</Link>
                            <Link href="/gs-servicos-industriais" className="nav-item" onClick={handleNavClick}>GS Soluções Industriais</Link>
                        </>
                    ) : isServices ? (
                        <>
                            <Link href="/gs-servicos-industriais#sobre" className="nav-item" onClick={handleNavClick}>Sobre</Link>
                            <Link href="/gs-servicos-industriais#portfolio" className="nav-item" onClick={handleNavClick}>Portfólio</Link>
                            <Link href="/gs-servicos-industriais#especialidades" className="nav-item" onClick={handleNavClick}>Especialidades</Link>
                            <Link href="/gs-servicos-industriais#clientes" className="nav-item" onClick={handleNavClick}>Clientes</Link>
                            <Link href="/gs-servicos-industriais#contato" className="nav-item" onClick={handleNavClick}>Orçamento</Link>
                            <Link href="/" className="nav-item opacity-70 hover:opacity-100" onClick={handleNavClick}>Portal Gringa</Link>
                        </>
                    ) : (
                        <>
                            <Link href="/loja#produtos" className={`nav-item ${isActive('/loja#produtos')}`} onClick={handleNavClick}>Produtos</Link>
                            <Link href="/rifa" className={`nav-item ${isActive('/rifa')}`} onClick={handleNavClick}>Rifa</Link>
                            <Link href="/" className="nav-item" onClick={handleNavClick}>Portal Gringa</Link>
                        </>
                    )}
                    {!isServices && <Link href={isStore ? '/loja#contato' : '/#contato'} className="nav-item" onClick={handleNavClick}>Contato</Link>}
                    {!isServices && <Link href="/sobre" className={`nav-item ${isActive('/sobre')}`} onClick={handleNavClick}>Sobre</Link>}

                    {!isPortal && !isServices && hasActiveRaffles && (
                        <Link href="/acompanhar-rifa" rel="nofollow" className={`nav-item ${isActive('/acompanhar-rifa')}`} onClick={handleNavClick}>
                            Meus Números
                        </Link>
                    )}
                </nav>

                <div className="header-direita" style={{ display: 'flex', alignItems: 'center', gap: '18px', zIndex: 51, position: 'relative' }}>
                    {!isPortal && !isServices && <Link
                        href="/favoritos"
                        rel="nofollow"
                        className="favoritos"
                        aria-label="Ver produtos favoritos"
                        onClick={handleNavClick}
                        style={{ display: 'flex', alignItems: 'center', position: 'relative', color: 'inherit' }}
                        title="Meus Favoritos"
                    >
                        <Heart
                            size={26}
                            color={mounted && wishlistCount > 0 ? 'var(--cor-destaque, #ff6b00)' : 'currentColor'}
                            fill={mounted && wishlistCount > 0 ? 'var(--cor-destaque, #ff6b00)' : 'none'}
                        />
                        <span
                            className="favoritos-contador"
                            style={{
                                minWidth: '18px',
                                height: '18px',
                                padding: '0 4px',
                                borderRadius: '999px',
                                fontSize: '0.75rem',
                                fontWeight: 'bold',
                                display: 'inline-grid',
                                placeItems: 'center',
                                backgroundColor: 'var(--cor-destaque, #ff6b00)',
                                color: '#000',
                                position: 'absolute',
                                top: '-6px',
                                right: '-8px'
                            }}
                        >
                            {mounted ? wishlistCount : 0}
                        </span>
                    </Link>}

                        {!isPortal && !isServices && <Link href="/carrinho" rel="nofollow" className="carrinho" aria-label="Ver carrinho de compras" onClick={handleNavClick} style={{ display: 'flex', alignItems: 'center', position: 'relative' }}>
                            <ShoppingCart size={28} />
                            <span
                                className="carrinho-contador"
                                style={{
                                    minWidth: '20px',
                                    display: 'inline-grid',
                                    placeItems: 'center',
                                    transform: isBouncing ? 'scale(1.3)' : 'scale(1)',
                                    transition: 'transform 0.2s ease-out',
                                    backgroundColor: isBouncing ? '#fff' : 'var(--cor-destaque)',
                                    color: isBouncing ? '#000' : 'inherit'
                                }}
                            >
                                {mounted ? totalItems : 0}
                            </span>
                        </Link>}

                        {isServices && (
                            <Link
                                href="/gs-servicos-industriais#contato"
                                onClick={handleNavClick}
                                className="hidden md:inline-flex items-center justify-center px-4 py-2 rounded-md font-bold text-xs uppercase tracking-wider transition-all shadow-md hover:brightness-110"
                                style={{
                                    backgroundColor: '#B84507',
                                    color: '#ffffff',
                                }}
                            >
                                Solicitar Orçamento
                            </Link>
                        )}

                        <button
                            type="button"
                            id="hamburger-btn"
                            className="hamburger-btn md:hidden"
                            aria-label={isMenuOpen ? 'Fechar menu de navegação' : 'Abrir menu de navegação'}
                            aria-expanded={isMenuOpen}
                            aria-controls="menu-navegacao"
                            onClick={toggleMenu}
                        >
                            {isMenuOpen ? <X size={32} /> : <Menu size={32} />}
                        </button>
                    </div>
            </div>
        </header>

        {isMenuOpen && <div className="overlay-menu !fixed !inset-0 !bg-black/50 !backdrop-blur-sm" aria-hidden="true" onClick={closeMenu} style={{ zIndex: 40 }}></div>}
        </>
    );
}
