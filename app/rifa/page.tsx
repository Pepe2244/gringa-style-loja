'use client';
import { useState, useEffect, useCallback, useMemo } from 'react';
import { supabase } from '@/lib/supabase';
import { Rifa } from '@/types';
import Link from 'next/link';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { useToast } from '@/context/ToastContext';
import { reservarNumerosRifa } from '@/app/actions/rifa';
import { Trophy } from 'lucide-react';
import { getProxiedImageUrl } from '@/utils/imageUrl';
import { FAQSchema, BreadcrumbSchema } from '@/components/SEO/StructuredData';
import { motion } from 'framer-motion';

interface RifaFront extends Omit<Rifa, 'status'> {
    status: 'ativa' | 'finalizada' | 'cancelada' | string;
}

export default function RifaPage() {
    const { showToast } = useToast();
    const [rifa, setRifa] = useState<RifaFront | null>(null);
    const [winner, setWinner] = useState<{ vencedor_numero: number | null; vencedor_nome: string; vencedor_telefone: string } | null>(null);
    const [loading, setLoading] = useState(true);
    const [selectedNumbers, setSelectedNumbers] = useState<number[]>([]);
    const [clientName, setClientName] = useState('');
    const [clientPhone, setClientPhone] = useState('');
    const [reserving, setReserving] = useState(false);
    const [searchTerm, setSearchTerm] = useState('');
    const [numberPage, setNumberPage] = useState(0);
    const [focusedInput, setFocusedInput] = useState<string | null>(null);
    const router = useRouter();

    const NUMBERS_PER_PAGE = 500;
    const totalDigitos = rifa ? String(Math.max(0, rifa.total_numeros - 1)).length : 1;

    const filteredNumbers = useMemo(() => {
        if (!rifa || rifa.total_numeros <= 0) return [];
        const query = searchTerm.trim();
        if (query) {
            const matches: number[] = [];
            for (let i = 0; i < rifa.total_numeros; i++) {
                const numStr = String(i).padStart(totalDigitos, '0');
                if (numStr.includes(query)) {
                    matches.push(i);
                    if (matches.length >= 500) break;
                }
            }
            return matches;
        }
        if (rifa.total_numeros <= NUMBERS_PER_PAGE) {
            return Array.from({ length: rifa.total_numeros }, (_, i) => i);
        }
        const start = numberPage * NUMBERS_PER_PAGE;
        const end = Math.min(start + NUMBERS_PER_PAGE, rifa.total_numeros);
        const pageNumbers: number[] = [];
        for (let i = start; i < end; i++) {
            pageNumbers.push(i);
        }
        return pageNumbers;
    }, [rifa, searchTerm, numberPage, totalDigitos]);

    const fetchRifa = useCallback(async (showLoadingState = true): Promise<RifaFront | null> => {
        if (showLoadingState) setLoading(true);
        let fetchedRifa: RifaFront | null = null;
        try {
            let { data: rifaData } = await supabase
                .from('rifas')
                .select('*')
                .eq('status', 'ativa')
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle();

            if (!rifaData) {
                const { data: lastRifa } = await supabase
                    .from('rifas')
                    .select('*')
                    .eq('status', 'finalizada')
                    .order('created_at', { ascending: false })
                    .limit(1)
                    .maybeSingle();

                rifaData = lastRifa;
            }

            if (rifaData) {
                fetchedRifa = rifaData as RifaFront;
                setRifa(fetchedRifa);

                setSelectedNumbers(current => {
                    const sold = new Set(rifaData.numeros_vendidos || []);
                    const reserved = new Set(rifaData.numeros_reservados || []);
                    return current.filter(n => !sold.has(n) && !reserved.has(n));
                });

                if (rifaData.status === 'finalizada') {
                    const response = await fetch(`/api/rifas/winner?id=${rifaData.id}`);
                    const result = await response.json();
                    if (!response.ok) throw new Error(result.error || 'Erro ao carregar o resultado.');
                    setWinner(result.winners?.find((item: { vencedor_numero: number }) => item.vencedor_numero === rifaData.numero_vencedor) || null);
                } else {
                    setWinner(null);
                }
            } else {
                setRifa(null);
            }
        } catch (error) {
            console.error('Erro ao buscar rifa:', error);
            if (showLoadingState) showToast('Erro ao carregar a rifa. Tente recarregar a página.', 'error');
        } finally {
            if (showLoadingState) setLoading(false);
        }
        return fetchedRifa;
    }, [showToast]);

    useEffect(() => {
        let channel: ReturnType<typeof supabase.channel>;

        fetchRifa(true);

        const pollInterval = setInterval(() => { fetchRifa(false); }, 30000);

        const setupRealtime = async () => {
            channel = supabase
                .channel('schema-db-changes')
                .on(
                    'postgres_changes',
                    { event: '*', schema: 'public', table: 'rifas' },
                    (payload) => {
                        console.log('Alteração na Rifa detectada em tempo real!', payload);
                        fetchRifa(false);
                    }
                )
                .subscribe((status) => {
                    console.log('Status de conexão do Supabase Realtime:', status);
                });
        };

        setupRealtime();

        return () => {
            clearInterval(pollInterval);
            if (channel) {
                supabase.removeChannel(channel);
            }
        };
    }, [fetchRifa]);

    const toggleNumber = (number: number) => {
        if (rifa?.status === 'finalizada') {
            showToast('Esta rifa já foi encerrada.', 'error');
            return;
        }

        let newSelection = [];
        if (selectedNumbers.includes(number)) {
            newSelection = selectedNumbers.filter(n => n !== number);
        } else {
            newSelection = [...selectedNumbers, number];
        }
        setSelectedNumbers(newSelection);
    };

    const handleSurpresinha = () => {
        if (!rifa || rifa.status === 'finalizada') return;
        const soldSet = new Set(rifa.numeros_vendidos || []);
        const reservedSet = new Set(rifa.numeros_reservados || []);
        const totalUnavailable = soldSet.size + reservedSet.size + selectedNumbers.length;

        if (totalUnavailable >= rifa.total_numeros) {
            showToast('Não há números suficientes disponíveis.', 'error');
            return;
        }

        const count = Math.min(5, rifa.total_numeros - totalUnavailable);
        const randomSelection: number[] = [];
        let attempts = 0;
        const maxAttempts = count * 200;

        while (randomSelection.length < count && attempts < maxAttempts) {
            attempts++;
            const candidate = Math.floor(Math.random() * rifa.total_numeros);
            if (
                !soldSet.has(candidate) &&
                !reservedSet.has(candidate) &&
                !selectedNumbers.includes(candidate) &&
                !randomSelection.includes(candidate)
            ) {
                randomSelection.push(candidate);
            }
        }

        if (randomSelection.length === 0) {
            showToast('Não foi possível sortear números disponíveis. Tente selecionar manualmente.', 'error');
            return;
        }

        setSelectedNumbers(current => [...current, ...randomSelection]);
        showToast(`${randomSelection.length} números aleatórios selecionados!`, 'success');
    };

    const handleReserve = async () => {
        if (!rifa || rifa.status === 'finalizada') return;
        if (!clientName.trim() || !clientPhone.trim() || selectedNumbers.length === 0) {
            showToast('Por favor, preencha seu nome, telefone e selecione pelo menos um número.', 'error');
            return;
        }

        setReserving(true);
        try {
            const freshRifa = await fetchRifa(false);
            if (!freshRifa || freshRifa.id !== rifa.id || freshRifa.status !== 'ativa') {
                throw new Error('Esta rifa foi pausada, encerrada ou substituída. A página foi atualizada.');
            }

            const soldSet = new Set(freshRifa.numeros_vendidos || []);
            const reservedSet = new Set(freshRifa.numeros_reservados || []);
            const conflitos = selectedNumbers.filter(n => soldSet.has(n) || reservedSet.has(n));

            if (conflitos.length > 0) {
                throw new Error("Um dos números que você escolheu acabou de ser reservado por outra pessoa. Atualizamos a lista.");
            }

            const result = await reservarNumerosRifa(freshRifa.id, selectedNumbers, clientName, clientPhone);

            if (!result.success) throw new Error(result.error);
            
            let participantId = null;
            if (Array.isArray(result.data) && result.data.length > 0) {
                participantId = result.data[0].participante_id || result.data[0].id || (typeof result.data[0] === 'number' ? result.data[0] : null);
            } else if (result.data && typeof result.data === 'object') {
                participantId = result.data.participante_id || result.data.id;
            } else if (typeof result.data === 'number' || typeof result.data === 'string') {
                participantId = result.data;
            }

            if (!participantId) {
                console.error("Erro Crítico: ID do Participante Ausente. Data completa:", result.data);
                throw new Error(`Ocorreu um erro ao obter sua reserva. Dados: ${JSON.stringify(result.data)}. Por favor contate o suporte.`);
            }

            if (!result.paymentToken) throw new Error('Não foi possível gerar o acesso seguro ao pagamento. Contate o suporte.');
            try {
                sessionStorage.setItem(`payment-access-${participantId}`, result.paymentToken);
            } catch {
                // sessionStorage pode estar desabilitado no navegador
            }
            const paymentHash = `#payment_access=${encodeURIComponent(result.paymentToken)}`;
            router.push(`/pagamento?participante_id=${participantId}${paymentHash}`);
        } catch (error: any) {
            const errorMessage = error instanceof Error ? error.message : 'Erro ao reservar. Tente novamente.';
            showToast(errorMessage, 'error');
            await fetchRifa(false);
            setSelectedNumbers([]);
        } finally {
            setReserving(false);
        }
    };

    const rifaFaq = (
        <>
            <FAQSchema questions={[
                {
                    q: "Sobre a Transparência do Sorteio",
                    a: "Nossos sorteios são realizados com total transparência assim que 100% das cotas forem vendidas e pagas. O resultado é auditável e pode ser correlacionado com a extração oficial da Loteria Federal ou realizado via sorteio criptograficamente seguro no sistema, garantindo que o sorteio seja 100% imparcial e imune a manipulação."
                },
                {
                    q: "Datas e Prazos",
                    a: "A data exata do sorteio é marcada e comunicada em nossos grupos de WhatsApp e Instagram (@gringastyle_br) logo após a venda da última cota. Assim que você reservar seu número, é fundamental enviar o comprovante de pagamento via WhatsApp no prazo estipulado (geralmente 24 horas), caso contrário, o número voltará a ficar disponível para o público."
                },
                {
                    q: "Como recebo meu prêmio?",
                    a: "Se você for o ganhador, nossa equipe entrará em contato imediatamente pelo WhatsApp cadastrado na hora da reserva. O envio do equipamento de solda TIG (máscara, tocha ou acessórios) é feito via transportadora ou Correios, totalmente documentado, e entregue direto na sua casa em qualquer lugar do Brasil."
                }
            ]} />
            <div className="rifa-faq" style={{ marginTop: '50px', background: '#111', padding: '35px', borderRadius: '12px', border: '1px solid #27272a', textAlign: 'left' }}>
                <h2 style={{ fontSize: '1.8rem', marginBottom: '25px', color: 'white', borderBottom: '2px solid var(--cor-destaque)', paddingBottom: '12px', display: 'inline-block' }}>Como funciona a Rifa Gringa Style? (Transparência e Regras)</h2>
                
                <details open style={{ marginBottom: '20px', borderBottom: '1px solid #27272a', paddingBottom: '15px' }}>
                    <summary style={{ color: 'var(--cor-destaque)', fontWeight: 'bold', fontSize: '1.2rem', cursor: 'pointer', listStyle: 'none', display: 'flex', alignItems: 'center' }}>
                        <span style={{ marginRight: '10px' }}>›</span> Sobre a Transparência do Sorteio
                    </summary>
                    <p style={{ color: '#ccc', lineHeight: '1.7', marginTop: '12px', paddingLeft: '20px' }}>Nossos sorteios são realizados com total transparência assim que 100% das cotas forem vendidas e pagas. O resultado é auditável e pode ser correlacionado com a extração oficial da Loteria Federal ou realizado via sorteio criptograficamente seguro no sistema, garantindo que o sorteio seja 100% imparcial e imune a manipulação.</p>
                </details>

                <details open style={{ marginBottom: '20px', borderBottom: '1px solid #27272a', paddingBottom: '15px' }}>
                    <summary style={{ color: 'var(--cor-destaque)', fontWeight: 'bold', fontSize: '1.2rem', cursor: 'pointer', listStyle: 'none', display: 'flex', alignItems: 'center' }}>
                        <span style={{ marginRight: '10px' }}>›</span> Datas e Prazos
                    </summary>
                    <p style={{ color: '#ccc', lineHeight: '1.7', marginTop: '12px', paddingLeft: '20px' }}>A data exata do sorteio é marcada e comunicada em nossos grupos de WhatsApp e Instagram (<strong>@gringastyle_br</strong>) logo após a venda da última cota. Assim que você reservar seu número, é fundamental enviar o comprovante de pagamento via WhatsApp no prazo estipulado (geralmente 24 horas), caso contrário, o número voltará a ficar disponível para o público.</p>
                </details>

                <details open style={{ paddingBottom: '5px' }}>
                    <summary style={{ color: 'var(--cor-destaque)', fontWeight: 'bold', fontSize: '1.2rem', cursor: 'pointer', listStyle: 'none', display: 'flex', alignItems: 'center' }}>
                        <span style={{ marginRight: '10px' }}>›</span> Como recebo meu prêmio?
                    </summary>
                    <p style={{ color: '#ccc', lineHeight: '1.7', marginTop: '12px', paddingLeft: '20px' }}>Se você for o ganhador, nossa equipe entrará em contato imediatamente pelo WhatsApp cadastrado na hora da reserva. O envio do equipamento de solda TIG (máscara, tocha ou acessórios) é feito via transportadora ou Correios, totalmente documentado, e entregue direto na sua casa em qualquer lugar do Brasil.</p>
                </details>

                <div style={{ marginTop: '24px', paddingTop: '16px', borderTop: '1px solid #27272a', display: 'flex', flexWrap: 'wrap', gap: '16px' }}>
                    <Link href="/historico" style={{ color: 'var(--cor-destaque)', textDecoration: 'underline', fontWeight: 'bold' }}>
                        Ver Histórico de Ganhadores e Sorteios Anteriores
                    </Link>
                    <Link href="/loja" style={{ color: '#ccc', textDecoration: 'underline' }}>
                        Conhecer Produtos na Loja Gringa Style
                    </Link>
                </div>
            </div>
        </>
    );

    if (loading) return (
        <>
            <BreadcrumbSchema items={[
                { name: 'Gringa Style', url: '/' },
                { name: 'Rifa', url: '/rifa' }
            ]} />
            <div className="container" id="rifa-container">
                <h1 className="titulo-secao" style={{ marginBottom: '12px' }}>Ações Entre Amigos & Rifas de Solda</h1>
                <p style={{ color: '#ccc', textAlign: 'center', marginBottom: '25px', fontSize: '1.1rem' }}>
                    Concorra a máscaras de solda personalizadas em fibra de vidro, tochas TIG e equipamentos profissionais com sorteio pela Loteria Federal.
                </p>
                <div className="rifa-card">
                    {[{ w: '70%', h: '40px' }, { w: '100%', h: '400px' }, { w: '50%', h: '24px' }, { w: '100%', h: '20px' }, { w: '100%', h: '20px' }].map((s, i) => (
                        <div key={i} style={{ background: '#333', borderRadius: '8px', height: s.h, width: s.w, marginBottom: '16px', animation: 'pulse 1.5s infinite ease-in-out' }} />
                    ))}
                </div>
                {rifaFaq}
                <style>{`@keyframes pulse { 0%,100%{opacity:.6} 50%{opacity:.25} }`}</style>
            </div>
        </>
    );

    if (!rifa) {
        return (
            <>
                <BreadcrumbSchema items={[
                    { name: 'Gringa Style', url: '/' },
                    { name: 'Rifa', url: '/rifa' }
                ]} />
                <div className="container" id="rifa-container" style={{ textAlign: 'center', padding: '50px 0' }}>
                    <div className="rifa-card" style={{ marginBottom: '40px' }}>
                        <h1 className="titulo-secao">Nenhuma Rifa no Momento</h1>
                        <p style={{ fontSize: '1.1em' }}>Em breve teremos novidades.</p>
                    </div>
                    {rifaFaq}
                </div>
            </>
        );
    }

    const soldSet = new Set(rifa.numeros_vendidos || []);
    const reservedSet = new Set(rifa.numeros_reservados || []);

    const isFinished = rifa.status === 'finalizada';
    const occupiedCount = new Set([...soldSet, ...reservedSet]).size;
    const isSoldOut = rifa.total_numeros <= 0 || occupiedCount >= rifa.total_numeros || isFinished;
    const progressPercent = rifa.total_numeros > 0
        ? Math.min(100, Math.round((soldSet.size / rifa.total_numeros) * 100))
        : 0;

    const totalPages = Math.ceil(rifa.total_numeros / NUMBERS_PER_PAGE);
    const startRange = numberPage * NUMBERS_PER_PAGE;
    const endRange = Math.min(startRange + NUMBERS_PER_PAGE, rifa.total_numeros);

    const selectedCount = selectedNumbers.length;
    const hasDiscountTier = Boolean(rifa.preco_numero_desconto_quantidade && rifa.preco_numero_desconto && rifa.preco_numero_desconto_quantidade > 0);
    const discountThreshold = rifa.preco_numero_desconto_quantidade || 0;
    const discountPrice = rifa.preco_numero_desconto ?? rifa.preco_numero;
    const currentUnitPrice = hasDiscountTier && selectedCount >= discountThreshold
        ? discountPrice
        : rifa.preco_numero;
    const totalPrice = selectedCount * currentUnitPrice;

    // Tratamento seguro da URL da imagem garantindo fallback para o Cloudflare/Local caso venha vazia
    const rawImage = rifa.imagem_premio_url?.trim() ? rifa.imagem_premio_url : '/imagens/logo_gringa_style.png';
    const imageUrl = getProxiedImageUrl(rawImage);

    const premioVencedor = winner;

    return (
        <>
            <BreadcrumbSchema items={[
                { name: 'Gringa Style', url: '/' },
                { name: 'Rifa', url: '/rifa' }
            ]} />
            <div className="container" id="rifa-container">
            <div className="rifa-card">
                <h1 className="titulo-secao">{rifa.nome_premio}</h1>

                <div className="relative w-full max-w-[600px] h-auto aspect-square mx-auto mb-6 rounded-xl overflow-hidden border border-zinc-800 bg-zinc-900 shadow-lg">
                    <Image 
                        src={imageUrl} 
                        alt={rifa.nome_premio || 'Prêmio da Rifa'} 
                        fill 
                        priority 
                        sizes="(max-width: 768px) 100vw, 600px" 
                        className="object-cover" 
                    />
                </div>

                {isFinished && (
                    <motion.div 
                        initial={{ opacity: 0, scale: 0.9 }}
                        animate={{ opacity: 1, scale: 1 }}
                        style={{ background: 'rgba(255, 165, 0, 0.1)', border: '2px solid orange', padding: '20px', borderRadius: '10px', marginBottom: '20px', textAlign: 'center' }}>
                        <Trophy size={48} color="orange" style={{ margin: '0 auto 10px' }} />
                        <h2 style={{ color: 'orange', margin: 0 }}>RIFA ENCERRADA</h2>
                        {rifa.numero_vencedor !== null && rifa.numero_vencedor !== undefined ? (
                            <div style={{ background: '#222', padding: '15px', borderRadius: '8px', marginTop: '15px' }}>
                                <p style={{ fontSize: '1.2rem', color: 'white', marginBottom: '10px' }}>
                                    O Número Vencedor foi: <br/><strong style={{ fontSize: '2.5rem', color: '#00ff88', letterSpacing: '2px' }}>{String(rifa.numero_vencedor).padStart(totalDigitos, '0')}</strong>
                                </p>
                                {premioVencedor && (
                                    <>
                                        <p style={{ color: '#ccc', margin: '5px 0', fontSize: '1.1rem' }}>🏆 Ganhador: <strong style={{color: 'white'}}>{premioVencedor.vencedor_nome}</strong></p>
                                        <p style={{ color: '#ccc', margin: '5px 0', fontSize: '1.1rem' }}>📱 Contato: <strong style={{color: 'white'}}>{premioVencedor.vencedor_telefone}</strong></p>
                                    </>
                                )}
                            </div>
                        ) : (
                            <p style={{ color: 'white', marginTop: '10px' }}>Sorteio realizado. Verifique os prêmios abaixo.</p>
                        )}
                        <Link href="/historico" style={{ display: 'inline-block', marginTop: '15px', color: 'orange', textDecoration: 'underline' }}>
                            Ver Histórico Completo
                        </Link>
                    </motion.div>
                )}

                <p className="rifa-descricao">{rifa.descricao}</p>

                {!isFinished && (
                    <p className="rifa-preco">Apenas R$ {rifa.preco_numero.toFixed(2).replace('.', ',')} por número!</p>
                )}

                <Link href={`/acompanhar-rifa?id=${rifa.id}`} rel="nofollow" className="btn btn-secundario" style={{ marginBottom: '20px', display: 'inline-block' }}>
                    Ver Participantes
                </Link>

                <div className="rifa-progresso-container" style={{ margin: '20px 0', textAlign: 'left' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '5px' }}>
                        <span>Progresso:</span>
                        <span>{progressPercent}% vendido</span>
                    </div>
                    <div style={{ width: '100%', height: '20px', backgroundColor: '#333', borderRadius: '10px', overflow: 'hidden' }}>
                        <div style={{ width: `${progressPercent}%`, height: '100%', backgroundColor: 'var(--cor-destaque)', transition: 'width 0.5s ease-in-out' }} />
                    </div>
                </div>

                {isFinished ? (
                    <div className="aviso-esgotado" style={{ background: '#333', color: '#d4d4d8', padding: '15px', borderRadius: '8px', fontWeight: 'bold' }}>
                        Esta rifa já foi sorteada e encerrada. Obrigado por participar!
                    </div>
                ) : isSoldOut ? (
                    <div className="aviso-esgotado" style={{ background: '#ff4444', color: 'white', padding: '15px', borderRadius: '8px', fontWeight: 'bold' }}>
                        RIFA ESGOTADA! O sorteio será realizado em breve!
                    </div>
                ) : (
                    <div className="rifa-actions-container" style={{ marginBottom: '20px' }}>
                        <h2 style={{ fontSize: '1.17rem', marginBottom: '10px' }}>Escolha seus números da sorte:</h2>
                        <div className="rifa-controls" style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center', marginBottom: '15px' }}>
                            <input type="number" aria-label="Buscar número da rifa" placeholder="Buscar número..." className="input-busca-rifa" value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} style={{ padding: '10px', borderRadius: '5px', border: '1px solid #444', background: '#222', color: 'white' }} />
                            <button type="button" className="btn btn-surpresinha" onClick={handleSurpresinha} style={{ background: 'var(--cor-destaque)', color: 'black', border: 'none', padding: '10px 15px', borderRadius: '5px', fontWeight: 'bold', cursor: 'pointer' }}>
                                🎲 Surpresinha (5)
                            </button>
                        </div>
                    </div>
                )}

                {rifa.total_numeros > NUMBERS_PER_PAGE && !searchTerm.trim() && (
                    <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '12px', margin: '15px 0', flexWrap: 'wrap' }}>
                        <button
                            type="button"
                            onClick={() => setNumberPage(p => Math.max(0, p - 1))}
                            disabled={numberPage === 0}
                            style={{ padding: '8px 14px', borderRadius: '5px', background: numberPage === 0 ? '#222' : '#333', color: numberPage === 0 ? '#666' : '#fff', border: '1px solid #444', cursor: numberPage === 0 ? 'not-allowed' : 'pointer', fontWeight: 'bold' }}
                        >
                            ← Faixa Anterior
                        </button>
                        <span style={{ color: '#ccc', fontSize: '0.95rem' }}>
                            Mostrando números <strong>{String(startRange).padStart(totalDigitos, '0')}</strong> a <strong>{String(endRange - 1).padStart(totalDigitos, '0')}</strong> (Página {numberPage + 1} de {totalPages})
                        </span>
                        <button
                            type="button"
                            onClick={() => setNumberPage(p => Math.min(totalPages - 1, p + 1))}
                            disabled={numberPage >= totalPages - 1}
                            style={{ padding: '8px 14px', borderRadius: '5px', background: numberPage >= totalPages - 1 ? '#222' : '#333', color: numberPage >= totalPages - 1 ? '#666' : '#fff', border: '1px solid #444', cursor: numberPage >= totalPages - 1 ? 'not-allowed' : 'pointer', fontWeight: 'bold' }}
                        >
                            Próxima Faixa →
                        </button>
                    </div>
                )}

                <div className={`numeros-grid ${isSoldOut ? 'desabilitado' : ''}`}>
                    {filteredNumbers.map((i) => {
                        const numStr = String(i).padStart(totalDigitos, '0');
                        const isSold = soldSet.has(i);
                        const isReserved = reservedSet.has(i);
                        const isOccupied = isSold || isReserved;
                        const isSelected = selectedNumbers.includes(i);
                        const isDisabled = isOccupied || isFinished || isSoldOut;
                        const statusLabel = isSold
                            ? 'vendido'
                            : isReserved
                                ? 'reservado'
                                : isFinished
                                    ? 'encerrado'
                                    : isSelected
                                        ? 'selecionado'
                                        : 'disponível';

                        return (
                            <button
                                key={i}
                                type="button"
                                disabled={isDisabled}
                                aria-pressed={!isOccupied ? isSelected : undefined}
                                aria-label={`Número ${numStr}, ${statusLabel}`}
                                className={`numero-rifa ${isOccupied ? 'ocupado' : ''} ${isSelected ? 'selecionado' : ''}`}
                                onClick={() => !isDisabled && toggleNumber(i)}
                                style={{ opacity: isFinished ? 0.5 : 1, cursor: isFinished || isOccupied ? 'not-allowed' : 'pointer' }}
                            >
                                {numStr}
                            </button>
                        );
                    })}
                </div>

                {!isSoldOut && !isFinished && selectedNumbers.length > 0 && (
                    <div className="resumo-selecao" style={{ display: 'block' }}>
                        <h3>Resumo da sua Seleção</h3>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', margin: '10px 0 15px' }}>
                            {selectedNumbers.slice().sort((a, b) => a - b).map(n => (
                                <span key={n} style={{ background: 'var(--cor-destaque)', color: '#000', padding: '3px 8px', borderRadius: '4px', fontWeight: 'bold', fontSize: '0.85rem' }}>
                                    {String(n).padStart(totalDigitos, '0')}
                                </span>
                            ))}
                        </div>
                        <p>Preço por número: <strong>R$ {currentUnitPrice.toFixed(2).replace('.', ',')}</strong></p>
                        {hasDiscountTier && selectedCount >= (rifa.preco_numero_desconto_quantidade || 0) && (
                            <p style={{ color: 'var(--cor-destaque)', marginTop: '8px' }}>
                                Desconto aplicado! Preço reduzido a R$ {rifa.preco_numero_desconto?.toFixed(2).replace('.', ',')} a partir de {rifa.preco_numero_desconto_quantidade} números.
                            </p>
                        )}
                        <p>Total a pagar: <strong id="total-a-pagar">R$ {totalPrice.toFixed(2).replace('.', ',')}</strong></p>
                        <div className="form-cliente">
                            <motion.div
                                animate={{ boxShadow: focusedInput === 'name' ? '0 0 10px rgba(255, 165, 0, 0.3)' : '0 0 0px rgba(255, 165, 0, 0)' }}
                                transition={{ duration: 0.2 }}
                                style={{ borderRadius: '5px' }}
                            >
                                <input 
                                    type="text" 
                                    aria-label="Seu nome completo"
                                    className="input-cliente" 
                                    placeholder="Seu nome completo" 
                                    value={clientName} 
                                    onChange={(e) => setClientName(e.target.value)}
                                    onFocus={() => setFocusedInput('name')}
                                    onBlur={() => setFocusedInput(null)}
                                    required 
                                />
                            </motion.div>
                            <motion.div
                                animate={{ boxShadow: focusedInput === 'phone' ? '0 0 10px rgba(255, 165, 0, 0.3)' : '0 0 0px rgba(255, 165, 0, 0)' }}
                                transition={{ duration: 0.2 }}
                                style={{ borderRadius: '5px' }}
                            >
                                <input 
                                    type="tel" 
                                    aria-label="Seu WhatsApp com DDD"
                                    className="input-cliente" 
                                    placeholder="Seu WhatsApp (DDD + Número)" 
                                    value={clientPhone} 
                                    onChange={(e) => setClientPhone(e.target.value)}
                                    onFocus={() => setFocusedInput('phone')}
                                    onBlur={() => setFocusedInput(null)}
                                    required 
                                />
                            </motion.div>
                            <button type="button" className="btn btn-finalizar" onClick={handleReserve} disabled={reserving}>
                                {reserving ? 'Reservando...' : 'Reservar e Pagar'}
                            </button>
                        </div>
                    </div>
                )}
            </div>
            {rifaFaq}
        </div>
    </>
    );
}
