'use client';

import { useState, useEffect, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { Rifa } from '@/types';
import Link from 'next/link';

function TrackingContent() {
    const searchParams = useSearchParams();
    const rifaIdParam = searchParams.get('id');

    const [loading, setLoading] = useState(true);
    const [rifa, setRifa] = useState<Rifa | null>(null);
    const [participantes, setParticipantes] = useState<any[]>([]);
    const [premios, setPremios] = useState<any[]>([]);
    const [searchTerm, setSearchTerm] = useState('');

    useEffect(() => {
        const fetchData = async () => {
            setLoading(true);
            try {
                const query = rifaIdParam ? `?id=${encodeURIComponent(rifaIdParam)}` : '';
                const response = await fetch(`/api/rifas/tracking${query}`);
                const data = await response.json();
                if (!response.ok) throw new Error(data.error || 'Erro ao buscar acompanhamento.');
                setRifa(data.rifa);
                setParticipantes(data.participantes || []);
                setPremios(data.premios || []);
            } catch (error) {
                console.error('Error fetching tracking data:', error);
            } finally {
                setLoading(false);
            }
        };

        fetchData();
    }, [rifaIdParam]);

    const filteredParticipantes = participantes.filter(p =>
        (p.nome || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
        (Array.isArray(p.numeros_escolhidos) ? p.numeros_escolhidos : []).some((n: number) => String(n).includes(searchTerm))
    );

    if (loading) {
        return (
            <div className="container">
                <div style={{ background: '#333', borderRadius: '8px', height: '44px', width: '60%', margin: '0 auto 30px', animation: 'pulse 1.5s infinite ease-in-out' }} />
                <div style={{ background: '#333', borderRadius: '25px', height: '46px', maxWidth: '500px', margin: '0 auto 30px', animation: 'pulse 1.5s infinite ease-in-out' }} />
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))', gap: '15px' }}>
                    {[1, 2, 3, 4, 5, 6].map(i => (
                        <div key={i} style={{ background: '#222', borderRadius: '8px', height: '110px', animation: 'pulse 1.5s infinite ease-in-out' }} />
                    ))}
                </div>
                <style>{`@keyframes pulse { 0%,100%{opacity:.6} 50%{opacity:.25} }`}</style>
            </div>
        );
    }

    if (!rifa) {
        return (
            <div className="container" style={{ textAlign: 'center', padding: '80px 0' }}>
                <div style={{ fontSize: '64px', marginBottom: '20px' }}>🎟️</div>
                <h2 style={{ fontSize: '1.8rem', marginBottom: '10px' }}>Nenhuma rifa encontrada</h2>
                <p style={{ color: '#aaa', marginBottom: '30px' }}>Não há rifas ativas ou o ID informado é inválido.</p>
                <Link href="/rifa" className="btn" style={{ display: 'inline-block' }}>Ver Rifas Disponíveis</Link>
            </div>
        );
    }

    return (
        <div className="container">
            <h1 className="titulo-secao">Participantes da Rifa: {rifa.nome_premio}</h1>

            {rifa.status === 'finalizada' && (
                <div style={{ background: 'rgba(255, 165, 0, 0.1)', border: '2px solid orange', padding: '20px', borderRadius: '10px', marginBottom: '30px', textAlign: 'center', maxWidth: '600px', margin: '0 auto 30px' }}>
                    <h2 style={{ color: 'orange', margin: '0 0 15px 0' }}>🏆 RIFA ENCERRADA E SORTEADA 🏆</h2>
                    {(() => {
                        const totalDigitos = String(rifa.total_numeros - 1).length;
                        const vencedores = premios.filter(p => p.vencedor_numero !== null && p.vencedor_numero !== undefined);

                        if (vencedores.length > 0) {
                            return (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '15px' }}>
                                    {vencedores.map((premio, idx) => (
                                        <div key={premio.id || idx} style={{ background: '#222', padding: '15px', borderRadius: '8px', border: '1px solid #333' }}>
                                            {premio.descricao && (
                                                <p style={{ color: 'var(--cor-destaque)', fontWeight: 'bold', fontSize: '1rem', margin: '0 0 8px 0' }}>
                                                    {premio.ordem ? `${premio.ordem}º Prêmio: ` : ''}{premio.descricao}
                                                </p>
                                            )}
                                            <p style={{ fontSize: '1.1rem', color: 'white', marginBottom: '8px' }}>
                                                Número Sorteado: <br />
                                                <strong style={{ fontSize: '2.2rem', color: '#00ff88', letterSpacing: '2px' }}>
                                                    {String(premio.vencedor_numero).padStart(totalDigitos, '0')}
                                                </strong>
                                            </p>
                                            <p style={{ color: '#ccc', margin: '4px 0', fontSize: '1.05rem' }}>
                                                Ganhador: <strong style={{ color: 'white' }}>{premio.vencedor_nome || 'Não informado'}</strong>
                                            </p>
                                            {premio.vencedor_telefone && (
                                                <p style={{ color: '#ccc', margin: '4px 0', fontSize: '1.05rem' }}>
                                                    Contato: <strong style={{ color: 'white' }}>{premio.vencedor_telefone}</strong>
                                                </p>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            );
                        }

                        if (rifa.numero_vencedor !== null && rifa.numero_vencedor !== undefined) {
                            return (
                                <div style={{ background: '#222', padding: '15px', borderRadius: '8px' }}>
                                    <p style={{ fontSize: '1.2rem', color: 'white', marginBottom: '10px' }}>
                                        Número Sorteado: <br />
                                        <strong style={{ fontSize: '2.5rem', color: '#00ff88', letterSpacing: '2px' }}>
                                            {String(rifa.numero_vencedor).padStart(totalDigitos, '0')}
                                        </strong>
                                    </p>
                                </div>
                            );
                        }

                        return <p style={{ color: 'white' }}>Nenhum vencedor atribuído no momento.</p>;
                    })()}
                </div>
            )}

            <div className="search-container" style={{ maxWidth: '500px', margin: '0 auto 30px' }}>
                <input
                    type="search"
                    aria-label="Buscar participante por nome ou número"
                    placeholder="Buscar por nome ou número..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    style={{ width: '100%', padding: '12px', borderRadius: '25px', border: 'none', background: '#333', color: 'white' }}
                />
            </div>

            <div className="lista-participantes">
                {filteredParticipantes.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: '60px 20px' }}>
                        <div style={{ fontSize: '56px', marginBottom: '16px' }}>🔍</div>
                        <h2 style={{ color: '#fff', marginBottom: '8px', fontSize: '1.17rem' }}>
                            {searchTerm ? 'Nenhum resultado encontrado' : 'Nenhum participante ainda'}
                        </h2>
                        <p style={{ color: '#aaa' }}>
                            {searchTerm
                                ? `Nenhum participante corresponde a "${searchTerm}". Tente outro nome ou número.`
                                : 'Seja o primeiro a participar desta rifa!'}
                        </p>
                        {searchTerm && (
                            <button type="button" onClick={() => setSearchTerm('')} style={{ marginTop: '16px', background: 'var(--cor-destaque)', border: 'none', borderRadius: '6px', padding: '10px 20px', fontWeight: 'bold', cursor: 'pointer', color: 'black' }}>
                                Limpar busca
                            </button>
                        )}
                    </div>
                ) : (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))', gap: '15px' }}>
                        {filteredParticipantes.map((p, index) => (
                            <div key={index} className="card-participante" style={{
                                background: '#222',
                                padding: '15px',
                                borderRadius: '8px',
                                borderLeft: p.status_pagamento === 'pago' ? '4px solid #00ff88' : (p.status_pagamento === 'cancelado' ? '4px solid #ff4444' : '4px solid #ffcc00')
                            }}>
                                <h2 style={{ margin: '0 0 10px 0', color: 'white', fontSize: '1rem', fontWeight: 'bold' }}>{p.nome || 'Participante'}</h2>
                                <p style={{ fontSize: '0.9em', color: '#ccc', marginBottom: '5px' }}>
                                    Status: <span style={{
                                        color: p.status_pagamento === 'pago' ? '#00ff88' : (p.status_pagamento === 'cancelado' ? '#ff4444' : '#ffcc00'),
                                        fontWeight: 'bold'
                                    }}>
                                        {p.status_pagamento === 'pago' ? 'Confirmado' : (p.status_pagamento === 'cancelado' ? 'Cancelado' : 'Aguardando')}
                                    </span>
                                </p>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
                                    {(Array.isArray(p.numeros_escolhidos) ? p.numeros_escolhidos : []).map((n: number) => (
                                        <span key={n} style={{ background: '#333', padding: '2px 6px', borderRadius: '4px', fontSize: '0.85em' }}>
                                            {String(n).padStart(String(Math.max(0, (rifa.total_numeros || 1) - 1)).length, '0')}
                                        </span>
                                    ))}
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>

            <div style={{ textAlign: 'center', marginTop: '40px', display: 'flex', justifyContent: 'center', gap: '15px', flexWrap: 'wrap' }}>
                <Link href="/rifa" className="btn btn-secundario">Voltar para a Rifa</Link>
                <Link href="/historico" className="btn" style={{ background: '#333', color: '#fff' }}>Histórico de Ganhadores</Link>
            </div>
        </div>
    );
}

export default function TrackingPage() {
    return (
        <Suspense fallback={<div className="container" style={{ padding: '50px 0', textAlign: 'center', color: 'white' }}>Carregando...</div>}>
            <TrackingContent />
        </Suspense>
    );
}