'use client';
import { useState, useEffect, useRef, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { Rifa } from '@/types';
import Link from 'next/link';
import Image from 'next/image';
import { getPaymentDetails } from '@/app/actions/pagamento';
import { Copy, Check, MessageCircle } from 'lucide-react';
import { useToast } from '@/context/ToastContext';
import { useAnalytics } from '@/components/AdvancedAnalytics';
import { buildWhatsAppUrl } from '@/lib/site-config';

function calculateRaffleTotal(count: number, r: any): number {
    const hasDiscountTier = Boolean(
        r?.preco_numero_desconto_quantidade &&
        r?.preco_numero_desconto &&
        r.preco_numero_desconto_quantidade > 0
    );
    const discountThreshold = r?.preco_numero_desconto_quantidade || 0;
    const discountPrice = r?.preco_numero_desconto ?? r?.preco_numero ?? 0;
    const unitPrice = hasDiscountTier && count >= discountThreshold
        ? discountPrice
        : (r?.preco_numero ?? 0);
    return count * unitPrice;
}

function PaymentContent() {
    const { showToast } = useToast();
    const searchParams = useSearchParams();
    const participanteId = searchParams.get('participante_id');

    const { trackEvent } = useAnalytics();

    const [loading, setLoading] = useState(true);
    const [participante, setParticipante] = useState<any>(null);
    const [rifa, setRifa] = useState<Rifa | null>(null);
    const [copiado, setCopiado] = useState(false);
    const [erro, setErro] = useState('');
    const hasTrackedBeginCheckoutRef = useRef(false);

    const pixKey = process.env.NEXT_PUBLIC_PIX_KEY || "";

    useEffect(() => {
        const fetchData = async () => {
            try {
                let token: string | null = null;
                if (participanteId) {
                    try {
                        token = sessionStorage.getItem(`payment-access-${participanteId}`);
                    } catch {
                        // Keep token lookup working via hash/query when sessionStorage is blocked.
                    }
                }
                const queryToken = searchParams.get('token') || searchParams.get('payment_access');
                if (!token && window.location.hash.startsWith('#payment_access=')) {
                    token = decodeURIComponent(window.location.hash.slice('#payment_access='.length));
                } else if (!token && queryToken) {
                    token = queryToken;
                }

                if (participanteId && token) {
                    try {
                        sessionStorage.setItem(`payment-access-${participanteId}`, token);
                    } catch {
                        // Keep the token in memory when session storage is unavailable.
                    }
                    if (window.location.hash.startsWith('#payment_access=')) {
                        window.history.replaceState(null, '', window.location.pathname + window.location.search);
                    }
                }
                if (!token) {
                    setErro('Acesso seguro à reserva não encontrado. Refaça a reserva ou contate o suporte.');
                    return;
                }
                const result = await getPaymentDetails(Number(participanteId), token);

                if (result.success) {
                    setParticipante(result.participante);
                    setRifa(result.rifa);
                } else {
                    console.error('Erro ao carregar pagamento:', result.error);
                    setErro(result.error || 'Erro ao buscar reserva.');
                }
            } catch (error) {
                console.error('Erro inesperado:', error);
                setErro('Erro de conexão.');
            } finally {
                setLoading(false);
            }
        };

        if (participanteId) {
            fetchData();
        } else {
            setLoading(false);
        }
    }, [participanteId, searchParams]);

    // Rastreia o abandono vs início de checkout
    useEffect(() => {
        if (participante && rifa && !hasTrackedBeginCheckoutRef.current) {
            hasTrackedBeginCheckoutRef.current = true;
            const total = calculateRaffleTotal(participante.numeros_escolhidos.length, rifa);
            trackEvent({
                event: 'begin_checkout',
                category: 'ecommerce',
                action: 'begin_checkout',
                value: total,
                customParameters: {
                    currency: 'BRL',
                    items: [{
                        item_id: `RIFA-${rifa.id}`,
                        item_name: `Rifa: ${rifa.nome_premio}`,
                        price: rifa.preco_numero,
                        quantity: participante.numeros_escolhidos.length
                    }]
                }
            });
        }
    }, [participante, rifa, trackEvent]);

    const copiarChavePix = () => {
        if (!pixKey) {
            showToast('A Chave PIX não foi configurada. Entre em contato com o suporte.', 'error');
            return;
        }
        navigator.clipboard.writeText(pixKey).then(() => {
            setCopiado(true);
            showToast('Chave PIX copiada!', 'success');

            // Medir interação com a chave PIX (indicador de intenção altíssima)
            trackEvent({
                event: 'interaction',
                category: 'payment',
                action: 'copy_pix',
                label: `RIFA-${rifa?.id}`
            });

            setTimeout(() => setCopiado(false), 2000);
        }).catch(() => {
            showToast('Não foi possível copiar a chave. Copie manualmente.', 'error');
        });
    };

    const enviarComprovante = () => {
        if (!participante || !rifa) return;

        const total = calculateRaffleTotal(participante.numeros_escolhidos.length, rifa);
        trackEvent({
            event: 'interaction',
            category: 'payment',
            action: 'send_payment_proof',
            value: total,
            label: `RIFA-${rifa.id}`,
        });

        const mensagem = `Olá! Acabei de fazer o pagamento da Rifa *${rifa.nome_premio}*.\n\n` +
            `*Nome:* ${participante.nome}\n` +
            `*Números:* ${participante.numeros_escolhidos.join(', ')}\n` +
            `*Valor:* R$ ${total.toFixed(2).replace('.', ',')}\n\n` +
            `Segue o comprovante em anexo.`;

        window.open(buildWhatsAppUrl(mensagem), '_blank');
    };

    if (loading) {
        return (
            <div className="container" style={{ maxWidth: '600px', margin: '40px auto', padding: '0 15px' }}>
                <div style={{ background: '#222', padding: '30px', borderRadius: '10px' }}>
                    {[{ w: '60%', h: '36px' }, { w: '100%', h: '120px' }, { w: '100%', h: '56px' }, { w: '100%', h: '56px' }].map((s, i) => (
                        <div key={i} style={{ background: '#333', borderRadius: '6px', height: s.h, width: s.w, marginBottom: '16px', animation: 'pulse 1.5s infinite ease-in-out' }} />
                    ))}
                </div>
                <style>{`@keyframes pulse { 0%,100%{opacity:.6} 50%{opacity:.25} }`}</style>
            </div>
        );
    }

    if (erro) {
        const whatsappHelpMessage = participanteId
            ? `Olá! Fiz a reserva de números na Rifa (Código da Reserva: #${participanteId}), mas preciso das informações para concluir o pagamento via PIX.`
            : 'Olá! Preciso de ajuda com o pagamento da minha reserva na rifa.';

        return (
            <div className="container" style={{ textAlign: 'center', padding: '80px 20px', maxWidth: '600px', margin: '0 auto' }}>
                <h2 style={{ color: '#ff4444', fontSize: '2rem', marginBottom: '16px' }}>Atenção à Reserva</h2>
                <p style={{ color: '#ccc', fontSize: '1.1rem', lineHeight: '1.6', marginBottom: '24px' }}>{erro}</p>

                <div style={{ display: 'flex', gap: '15px', justifyContent: 'center', flexWrap: 'wrap' }}>
                    <a
                        href={buildWhatsAppUrl(whatsappHelpMessage)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', backgroundColor: '#25D366', color: '#000', fontWeight: 'bold' }}
                    >
                        <MessageCircle size={20} />
                        Confirmar no WhatsApp
                    </a>
                    <Link href="/acompanhar-rifa" className="btn btn-secundario" style={{ display: 'inline-block' }}>
                        Ver Meus Números
                    </Link>
                    <Link href="/rifa" className="btn" style={{ display: 'inline-block' }}>
                        Voltar para Rifas
                    </Link>
                </div>
            </div>
        );
    }

    if (!participante || !rifa) {
        return (
            <div className="container" style={{ textAlign: 'center', padding: '100px 0' }}>
                <h2>Reserva não encontrada</h2>
                <Link href="/rifa" className="btn">Voltar</Link>
            </div>
        );
    }

    const total = calculateRaffleTotal(participante.numeros_escolhidos.length, rifa);

    return (
        <div className="container">
            <div className="pagamento-card" style={{ maxWidth: '600px', margin: '40px auto', background: '#222', padding: '30px', borderRadius: '10px' }}>
                <h1 className="titulo-secao" style={{ fontSize: '32px' }}>Pagamento da Reserva</h1>

                <div className="detalhes-reserva" style={{ marginBottom: '30px', background: '#333', padding: '20px', borderRadius: '8px' }}>
                    <p style={{ marginBottom: '10px' }}><strong>Participante:</strong> {participante.nome}</p>
                    <p style={{ marginBottom: '10px' }}><strong>Rifa:</strong> {rifa.nome_premio}</p>
                    <p style={{ marginBottom: '10px' }}><strong>Números:</strong> <span style={{ color: 'var(--cor-destaque)' }}>{participante.numeros_escolhidos.join(', ')}</span></p>
                    <p className="valor-total" style={{ fontSize: '24px', fontWeight: 'bold', marginTop: '15px', color: '#00ff88' }}>
                        Total: R$ {total.toFixed(2).replace('.', ',')}
                    </p>
                </div>

                <div className="area-pix" style={{ textAlign: 'center' }}>
                    <h2 style={{ fontSize: '1.17rem', marginBottom: '15px', color: '#fff' }}>Pagamento via PIX</h2>
                    <p style={{ marginBottom: '15px', color: '#ccc' }}>Copie a chave e pague no seu banco:</p>

                    <div className="chave-pix-container" style={{ display: 'flex', gap: '10px', marginBottom: '20px' }}>
                        <input
                            type="text"
                            aria-label="Chave PIX para pagamento"
                            value={pixKey}
                            readOnly
                            placeholder="Chave não configurada"
                            style={{ flex: 1, padding: '12px', borderRadius: '5px', border: '1px solid #555', background: '#111', color: '#fff', textAlign: 'center' }}
                        />
                        <button
                            type="button"
                            onClick={copiarChavePix}
                            style={{
                                padding: '0 20px',
                                background: copiado ? '#28a745' : 'var(--cor-destaque)',
                                color: copiado ? 'white' : 'black',
                                border: 'none',
                                borderRadius: '5px',
                                cursor: 'pointer',
                                fontWeight: 'bold',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '5px'
                            }}
                        >
                            {copiado ? <Check size={18} /> : <Copy size={18} />}
                            {copiado ? 'Copiado!' : 'Copiar'}
                        </button>
                    </div>

                    <div className="qr-code-container" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px' }}>
                        <div style={{ background: 'white', padding: '10px', borderRadius: '8px' }}>
                            <Image
                                src="/imagens/pix-qrcode-placeholder.png"
                                alt="QR Code Pix"
                                width={200}
                                height={200}
                                style={{ width: '200px', height: 'auto' }}
                                onError={(e) => {
                                    (e.target as HTMLImageElement).style.display = 'none';
                                }}
                            />
                        </div>
                        <p style={{ fontSize: '0.8em', color: '#a1a1aa' }}>(QR Code ilustrativo)</p>
                    </div>
                </div>

                <hr style={{ borderColor: '#444', margin: '30px 0' }} />

                <div className="passo-a-passo" style={{ textAlign: 'left', marginBottom: '30px' }}>
                    <h2 style={{ fontSize: '1.17rem', color: 'var(--cor-destaque)', marginBottom: '10px' }}>Próximos Passos:</h2>
                    <ol style={{ paddingLeft: '20px', color: '#ccc', lineHeight: '1.6' }}>
                        <li>Faça o pagamento do valor exato.</li>
                        <li>Envie o comprovante no WhatsApp.</li>
                        <li>Aguarde a confirmação.</li>
                    </ol>
                </div>

                <button
                    type="button"
                    className="btn"
                    onClick={enviarComprovante}
                    style={{
                        width: '100%',
                        padding: '15px',
                        fontSize: '18px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '10px',
                        background: '#25D366',
                        color: '#052e16',
                        cursor: 'pointer',
                        fontWeight: 'bold'
                    }}
                >
                    <MessageCircle size={24} />
                    Enviar Comprovante
                </button>
            </div>
        </div>
    );
}

export default function PaymentPage() {
    return (
        <Suspense fallback={<div className="container" style={{ padding: '50px 0', textAlign: 'center', color: 'white' }}>Carregando...</div>}>
            <PaymentContent />
        </Suspense>
    );
}