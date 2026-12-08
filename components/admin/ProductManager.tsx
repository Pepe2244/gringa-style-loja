'use client';

import { useState, useEffect, useMemo } from 'react';
import Image from 'next/image';
// Caminhos relativos para compatibilidade com o ambiente atual
import { supabase } from '../../lib/supabase';
import { Product, Category, ProductVariant } from '../../types';
import { Trash2, Edit, Plus, AlertCircle, AlertTriangle, Loader2, Package, Tag, Settings2, RefreshCw, Calendar, Eye, Store } from 'lucide-react';
import { compressImage } from '../../utils/imageCompression';
import { getProxiedImageUrl } from '../../utils/imageUrl';
import {
    checkMerchantSchemaStatus,
    deleteProduct,
    getAdminProducts,
    getShippingPolicies,
    saveProduct,
    setProductStock,
    setProductProntaEntrega,
    type MerchantSchemaStatus,
} from '@/app/actions/admin-data';
import { revalidateProductCache } from '@/app/actions/produtos';
import { slugify, getCanonicalProductSlug } from '@/utils/slugify';
import { isProntaEntrega, stripAvailabilityTags, applyProntaEntregaToTags } from '@/utils/productAvailability';
import {
    getUniqueVisualVariantKeys,
    isModelAndSizeVariantType,
    resolveVariantImageUrl,
    sanitizeVariantImageMap,
} from '@/utils/variantSelection';
import {
    validateMerchantProduct,
    type MerchantProductInput,
    type ShippingPolicyRecord,
} from '@/lib/merchant';
import ProductMerchantTab, {
    merchantFormStateToPayload,
    productToMerchantFormState,
    type MerchantFormState,
} from './ProductMerchantTab';

function toDatetimeLocal(isoStr?: string | null): string {
    if (!isoStr) return '';
    try {
        const d = new Date(isoStr);
        if (isNaN(d.getTime())) return '';
        const pad = (n: number) => String(n).padStart(2, '0');
        const year = d.getFullYear();
        const month = pad(d.getMonth() + 1);
        const day = pad(d.getDate());
        const hours = pad(d.getHours());
        const minutes = pad(d.getMinutes());
        return `${year}-${month}-${day}T${hours}:${minutes}`;
    } catch {
        return '';
    }
}

function fromDatetimeLocal(localStr?: string): string | null {
    if (!localStr || !localStr.trim()) return null;
    const d = new Date(localStr);
    if (isNaN(d.getTime())) return null;
    return d.toISOString();
}

export interface ProductManagerProps {
    initialEditProductId?: number | null;
    initialModalTab?: 'geral' | 'merchant' | 'previa';
    onConsumeInitialEdit?: () => void;
}

export default function ProductManager({
    initialEditProductId = null,
    initialModalTab = 'geral',
    onConsumeInitialEdit,
}: ProductManagerProps) {
    const [products, setProducts] = useState<Product[]>([]);
    const [categories, setCategories] = useState<Category[]>([]);
    const [showModal, setShowModal] = useState(false);
    const [editingProduct, setEditingProduct] = useState<Product | null>(null);
    const [modalTab, setModalTab] = useState<'geral' | 'merchant' | 'previa'>('geral');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [schemaStatus, setSchemaStatus] = useState<MerchantSchemaStatus | null>(null);
    const [shippingPolicies, setShippingPolicies] = useState<ShippingPolicyRecord[]>([]);
    const [syncingCache, setSyncingCache] = useState(false);
    const [togglingIds, setTogglingIds] = useState<number[]>([]);

    // Campos do Formulário Restaurados
    const [nome, setNome] = useState('');
    const [descricao, setDescricao] = useState('');
    const [preco, setPreco] = useState('');
    const [precoPromocional, setPrecoPromocional] = useState('');
    const [precoPix, setPrecoPix] = useState('');
    const [categoriaId, setCategoriaId] = useState('');
    const [tags, setTags] = useState('');
    const [em_estoque, setEmEstoque] = useState(true);
    const [prontaEntrega, setProntaEntrega] = useState(false);
    const [variantTipo, setVariantTipo] = useState('');
    const [variantOpcoes, setVariantOpcoes] = useState('');
    const [variantImagens, setVariantImagens] = useState<Record<string, string>>({});
    const [activeVariantPhotoKey, setActiveVariantPhotoKey] = useState<string | null>(null);
    const [merchantState, setMerchantState] = useState<MerchantFormState>(() =>
        productToMerchantFormState()
    );

    // Promoção Agendada
    const [inicioPromocao, setInicioPromocao] = useState('');
    const [fimPromocao, setFimPromocao] = useState('');
    const [temAgendamentoPromo, setTemAgendamentoPromo] = useState(false);

    const [mediaFiles, setMediaFiles] = useState<File[]>([]);
    const [mediaPreviews, setMediaPreviews] = useState<string[]>([]);
    const [existingMedia, setExistingMedia] = useState<string[]>([]);

    useEffect(() => {
        const init = async () => {
            setLoading(true);
            try {
                await Promise.all([
                    fetchProducts(),
                    fetchCategories(),
                    fetchSchemaStatus(),
                    fetchShippingPolicies(),
                ]);
            } finally {
                setLoading(false);
            }
        };
        init();
    }, []);

    const fetchSchemaStatus = async () => {
        try {
            const result = await checkMerchantSchemaStatus();
            if (result.success) {
                setSchemaStatus(result.data);
            }
        } catch (err) {
            console.error('Erro ao verificar schema Merchant 2.0:', err);
        }
    };

    const fetchShippingPolicies = async () => {
        try {
            const result = await getShippingPolicies();
            if (result.success) {
                setShippingPolicies(result.data || []);
            }
        } catch (err) {
            console.error('Erro ao buscar políticas de frete:', err);
        }
    };

    const fetchProducts = async () => {
        try {
            const result = await getAdminProducts();
            if (!result.success) throw new Error(result.error || 'Falha na ligação com o banco de dados.');
            setProducts(result.data || []);
            setError(null);
        } catch (err: any) {
            console.error('Erro ao buscar produtos:', err);
            setError(err?.message || 'Falha na ligação com o banco de dados.');
        }
    };

    const fetchCategories = async () => {
        try {
            const { data, error } = await supabase.from('categorias').select('*').order('nome');
            if (error) throw error;
            if (data) setCategories(data);
        } catch (err: any) {
            console.error('Erro ao buscar categorias:', err);
        }
    };

    const openModal = (
        product: Product | null = null,
        tab: 'geral' | 'merchant' | 'previa' = 'geral'
    ) => {
        setEditingProduct(product);
        setModalTab(tab);
        if (product) {
            setNome(product.nome || '');
            setDescricao(product.descricao || '');
            setPreco(product.preco != null ? String(product.preco) : '');
            setPrecoPromocional(product.preco_promocional != null ? String(product.preco_promocional) : '');
            setPrecoPix(product.preco_pix != null ? String(product.preco_pix) : '');
            setCategoriaId(product.categoria_id != null ? String(product.categoria_id) : '');
            setTags(stripAvailabilityTags(product.tags).join(', '));
            setEmEstoque(Boolean(product.em_estoque));
            setProntaEntrega(isProntaEntrega(product));

            const variants = product.variants as unknown as ProductVariant | null;
            setVariantTipo(variants?.tipo || '');
            setVariantOpcoes(variants?.opcoes?.join(', ') || '');
            setVariantImagens(
                variants?.imagens && typeof variants.imagens === 'object' && !Array.isArray(variants.imagens)
                    ? { ...variants.imagens }
                    : {}
            );
            setActiveVariantPhotoKey(null);
            const medias = (Array.isArray(product.media_urls) && product.media_urls.length > 0)
                ? product.media_urls
                : (Array.isArray(product.imagens) ? product.imagens : []);
            setExistingMedia(medias);

            const iniLocal = toDatetimeLocal(product.inicio_promocao);
            const fimLocal = toDatetimeLocal(product.fim_promocao);
            setInicioPromocao(iniLocal);
            setFimPromocao(fimLocal);
            setTemAgendamentoPromo(Boolean(product.inicio_promocao || product.fim_promocao));
            setMerchantState(productToMerchantFormState(product));
        } else {
            resetFormFields();
        }
        mediaPreviews.forEach(url => URL.revokeObjectURL(url));
        setMediaFiles([]);
        setMediaPreviews([]);
        setShowModal(true);
    };

    const closeModal = () => {
        mediaPreviews.forEach(url => URL.revokeObjectURL(url));
        setMediaFiles([]);
        setMediaPreviews([]);
        setShowModal(false);
    };

    const resetFormFields = () => {
        setNome('');
        setDescricao('');
        setPreco('');
        setPrecoPromocional('');
        setPrecoPix('');
        setCategoriaId('');
        setTags('');
        setEmEstoque(true);
        setProntaEntrega(false);
        setVariantTipo('');
        setVariantOpcoes('');
        setVariantImagens({});
        setActiveVariantPhotoKey(null);
        setExistingMedia([]);
        setInicioPromocao('');
        setFimPromocao('');
        setTemAgendamentoPromo(false);
        setMerchantState(productToMerchantFormState());
    };

    useEffect(() => {
        if (loading || initialEditProductId == null) return;
        const found = products.find((p) => p.id === initialEditProductId);
        if (found) {
            openModal(found, initialModalTab || 'merchant');
        }
        onConsumeInitialEdit?.();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [loading, initialEditProductId, products]);

    const selectedCategory = useMemo(
        () => categories.find((c) => String(c.id) === categoriaId),
        [categories, categoriaId]
    );

    const parsedVariantOptions = useMemo(
        () => variantOpcoes.split(',').map((s) => s.trim()).filter(Boolean),
        [variantOpcoes]
    );

    const visualVariantKeys = useMemo(
        () => getUniqueVisualVariantKeys({ tipo: variantTipo.trim(), opcoes: parsedVariantOptions }),
        [variantTipo, parsedVariantOptions]
    );

    const existingImageOptions = useMemo(
        () => existingMedia.filter((url) => !/\.(mp4|webm|mov|ogg|avi|mkv)($|\?)/i.test(url)),
        [existingMedia]
    );

    const draftMerchantProduct: MerchantProductInput = useMemo(() => {
        const merchantPayload = merchantFormStateToPayload(merchantState);
        const parsedPreco = parseFloat(preco.replace(',', '.'));
        const parsedPromo = precoPromocional.trim() ? parseFloat(precoPromocional.replace(',', '.')) : null;
        const parsedPix = precoPix.trim() ? parseFloat(precoPix.replace(',', '.')) : null;
        const trimmedTipo = variantTipo.trim();
        const trimmedOpcoes = parsedVariantOptions;
        const sanitizedVariantImages = sanitizeVariantImageMap(
            { tipo: trimmedTipo, opcoes: trimmedOpcoes },
            variantImagens,
            existingImageOptions
        );
        const variants =
            trimmedTipo && trimmedOpcoes.length > 0
                ? {
                      tipo: trimmedTipo,
                      opcoes: trimmedOpcoes,
                      ...(sanitizedVariantImages ? { imagens: sanitizedVariantImages } : {}),
                  }
                : null;
        const generatedSlug =
            editingProduct && editingProduct.nome === nome && editingProduct.slug
                ? getCanonicalProductSlug({ id: editingProduct.id, nome, slug: editingProduct.slug })
                : slugify(nome || 'produto');

        return {
            id: editingProduct?.id ?? 'novo',
            nome: nome || editingProduct?.nome || '',
            slug: generatedSlug,
            descricao,
            preco: Number.isFinite(parsedPreco) ? parsedPreco : 0,
            preco_promocional: parsedPromo !== null && Number.isFinite(parsedPromo) ? parsedPromo : null,
            preco_pix: parsedPix !== null && Number.isFinite(parsedPix) ? parsedPix : null,
            categoria_id: categoriaId ? parseInt(categoriaId, 10) : null,
            categoriaNome: selectedCategory?.nome ?? null,
            tags: applyProntaEntregaToTags(
                tags.split(',').map((s) => s.trim()).filter(Boolean),
                prontaEntrega
            ),
            em_estoque,
            media_urls: existingMedia,
            imagens: existingMedia,
            variants,
            inicio_promocao: temAgendamentoPromo ? fromDatetimeLocal(inicioPromocao) : null,
            fim_promocao: temAgendamentoPromo ? fromDatetimeLocal(fimPromocao) : null,
            ...merchantPayload,
        };
    }, [
        merchantState,
        preco,
        precoPromocional,
        precoPix,
        variantTipo,
        parsedVariantOptions,
        variantImagens,
        existingImageOptions,
        editingProduct,
        nome,
        descricao,
        categoriaId,
        selectedCategory?.nome,
        tags,
        prontaEntrega,
        em_estoque,
        existingMedia,
        temAgendamentoPromo,
        inicioPromocao,
        fimPromocao,
    ]);

    const activeDraftPolicy = useMemo(() => {
        if (shippingPolicies.length === 0) return null;
        if (merchantState.shipping_policy_id) {
            const byId = shippingPolicies.find(
                (p) => p.id === merchantState.shipping_policy_id && p.active !== false
            );
            if (byId) return byId;
        }
        const trimmedLabel = merchantState.shipping_label.trim();
        if (trimmedLabel) {
            return (
                shippingPolicies.find((p) => p.shipping_label === trimmedLabel && p.active !== false) ??
                null
            );
        }
        return null;
    }, [shippingPolicies, merchantState.shipping_policy_id, merchantState.shipping_label]);

    const merchantLiveDiagnostic = useMemo(
        () => validateMerchantProduct(draftMerchantProduct, { shippingPolicy: activeDraftPolicy }),
        [draftMerchantProduct, activeDraftPolicy]
    );
    const merchantIssueCount =
        merchantLiveDiagnostic.errors.length + merchantLiveDiagnostic.warnings.length;

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.files && e.target.files.length > 0) {
            const files = Array.from(e.target.files);
            setMediaFiles(prev => [...prev, ...files]);
            const newPreviews = files.map(file => URL.createObjectURL(file));
            setMediaPreviews(prev => [...prev, ...newPreviews]);
        }
    };

    const removeNewMedia = (index: number) => {
        const previewToRemove = mediaPreviews[index];
        if (previewToRemove) {
            URL.revokeObjectURL(previewToRemove);
        }
        setMediaFiles(prev => prev.filter((_, i) => i !== index));
        setMediaPreviews(prev => prev.filter((_, i) => i !== index));
    };

    const removeExistingMedia = (urlToRemove: string) => {
        setExistingMedia(prev => prev.filter(url => url !== urlToRemove));
        setVariantImagens(prev => {
            const next: Record<string, string> = {};
            for (const [k, v] of Object.entries(prev)) {
                if (v !== urlToRemove) next[k] = v;
            }
            return next;
        });
    };

    const clearAllExistingMedia = () => {
        if (confirm('Remover todas as fotos atuais?')) {
            setExistingMedia([]);
            setVariantImagens({});
            setActiveVariantPhotoKey(null);
        }
    };

    const handleSave = async (e: React.FormEvent) => {
        e.preventDefault();

        if (!nome.trim()) {
            setModalTab('geral');
            alert('Por favor, informe o Nome do Item na aba Geral.');
            return;
        }

        const parsedPrecoPrecheck = parseFloat(preco.replace(',', '.'));
        if (isNaN(parsedPrecoPrecheck) || parsedPrecoPrecheck <= 0) {
            setModalTab('geral');
            alert('Por favor, informe um Preço Base válido maior que zero na aba Geral.');
            return;
        }

        if (!categoriaId) {
            setModalTab('geral');
            alert('Por favor, selecione uma Categoria na aba Geral.');
            return;
        }

        if (!descricao.trim()) {
            setModalTab('geral');
            alert('Por favor, informe a Descrição Curta na aba Geral.');
            return;
        }

        setLoading(true);

        const finalMediaUrls = [...existingMedia];

        for (const file of mediaFiles) {
            let fileToUpload: File = file;
            let fileName = file.name;

            const isImage = file.type?.startsWith('image/') || /\.(jpe?g|png|webp|avif|bmp|gif)$/i.test(file.name);
            if (isImage) {
                try {
                    const compressedFile = await compressImage(file);
                    fileToUpload = compressedFile;
                    fileName = compressedFile.name;
                } catch (error) {
                    console.error('Erro na compressão:', error);
                }
            }

            try {
                const formData = new FormData();
                formData.append('file', fileToUpload, fileName);

                const response = await fetch('/api/upload', {
                    method: 'POST',
                    body: formData,
                });

                if (!response.ok) {
                    const errData = await response.json().catch(() => ({}));
                    throw new Error(errData.error || `HTTP ${response.status}: Falha no upload`);
                }

                const result = await response.json();
                if (result.url) {
                    finalMediaUrls.push(result.url);
                }
            } catch (uploadErr: any) {
                console.error('Erro ao enviar imagem:', uploadErr);
                alert(`Erro ao subir imagem: ${uploadErr.message}. O produto não foi salvo para evitar inconsistência nas mídias.`);
                setLoading(false);
                return;
            }
        }

        const trimmedTipo = variantTipo.trim();
        const trimmedOpcoes = variantOpcoes.split(',').map(s => s.trim()).filter(Boolean);
        const sanitizedVariantImages = sanitizeVariantImageMap(
            { tipo: trimmedTipo, opcoes: trimmedOpcoes },
            variantImagens,
            finalMediaUrls
        );
        const variants = (trimmedTipo && trimmedOpcoes.length > 0) ? {
            tipo: trimmedTipo,
            opcoes: trimmedOpcoes,
            ...(sanitizedVariantImages ? { imagens: sanitizedVariantImages } : {}),
        } : null;

        const generatedSlug = editingProduct && editingProduct.nome === nome && editingProduct.slug
            ? getCanonicalProductSlug({ id: editingProduct.id, nome, slug: editingProduct.slug })
            : slugify(nome);

        const parsedPreco = parseFloat(preco.replace(',', '.'));
        const parsedPromo = precoPromocional.trim() ? parseFloat(precoPromocional.replace(',', '.')) : null;
        const parsedPix = precoPix.trim() ? parseFloat(precoPix.replace(',', '.')) : null;

        if (isNaN(parsedPreco) || parsedPreco <= 0) {
            alert('Por favor, informe um Preço Base válido maior que zero.');
            setLoading(false);
            return;
        }

        if (parsedPromo !== null && !isNaN(parsedPromo) && parsedPromo >= parsedPreco) {
            const prosseguir = confirm(
                `Atenção: O Preço Promocional (R$ ${parsedPromo.toFixed(2)}) é MAIOR ou IGUAL ao Preço Base (R$ ${parsedPreco.toFixed(2)}).\n\nPara que a promoção "De R$ 450 por R$ 420" funcione na vitrine, o Preço Base deve ser o maior (ex: 450) e o Promocional deve ser o menor (ex: 420).\n\nDeseja salvar mesmo assim?`
            );
            if (!prosseguir) {
                setLoading(false);
                return;
            }
        }

        const isoInicio = temAgendamentoPromo ? fromDatetimeLocal(inicioPromocao) : null;
        const isoFim = temAgendamentoPromo ? fromDatetimeLocal(fimPromocao) : null;

        if (isoInicio && isoFim && new Date(isoInicio) > new Date(isoFim)) {
            alert('A data de início da promoção não pode ser posterior à data de término.');
            setLoading(false);
            return;
        }

        const merchantPayload = merchantFormStateToPayload(merchantState);

        const productData = {
            nome,
            slug: generatedSlug,
            descricao,
            preco: parsedPreco,
            preco_promocional: parsedPromo,
            preco_pix: parsedPix,
            categoria_id: categoriaId ? parseInt(categoriaId) : null,
            tags: applyProntaEntregaToTags(tags.split(',').map(s => s.trim()).filter(Boolean), prontaEntrega),
            em_estoque,
            media_urls: finalMediaUrls,
            variants,
            inicio_promocao: isoInicio,
            fim_promocao: isoFim,
            ...merchantPayload,
        };

        try {
            const result = await saveProduct(productData, editingProduct?.id);
            if (!result.success) throw new Error(result.error);
            if (result.data?.migrationPending && result.data.warning) {
                alert(result.data.warning);
            } else {
                alert(editingProduct ? 'Produto atualizado com sucesso!' : 'Produto criado com sucesso!');
            }
            closeModal();
            fetchProducts();
        } catch (error: any) {
            console.error('Erro ao salvar produto:', error);
            const message = String(error?.message || 'Erro desconhecido ao salvar produto.');
            if (message.startsWith('MIGRATION_REQUIRED:')) {
                alert(message.replace(/^MIGRATION_REQUIRED:\s*/i, 'Migração obrigatória pendente:\n\n'));
            } else {
                alert(`Erro ao salvar: ${message}`);
            }
        } finally {
            setLoading(false);
        }
    };

    const handleDelete = async (id: number) => {
        if (!confirm('Tem certeza que deseja excluir este produto definitivamente? A ação não pode ser desfeita.')) return;

        // Atualização Otimista: Remove da UI imediatamente para sensação de fluidez
        const previousProducts = [...products];
        setProducts(products.filter(p => p.id !== id));

        try {
            const result = await deleteProduct(id);
            if (!result.success) throw new Error(result.error);

            // Feedback silencioso (opcional, pode usar um toast aqui se preferir)
            console.log(`Produto ${id} excluído com sucesso e cache limpo.`);
        } catch (error: any) {
            console.error('Erro na exclusão do produto:', error);
            alert(`Falha ao excluir o produto: ${error.message}`);
            // Reverte a atualização otimista caso falhe
            setProducts(previousProducts);
        }
    };

    const toggleStock = async (id: number, currentStatus: boolean) => {
        if (togglingIds.includes(id)) return;
        const newStatus = !currentStatus;

        setTogglingIds((prev) => [...prev, id]);
        // Atualização otimista
        setProducts((prev) => prev.map(p => p.id === id ? { ...p, em_estoque: newStatus } : p));

        try {
            const result = await setProductStock(id, newStatus);
            if (!result.success) throw new Error(result.error);
        } catch (error: any) {
            console.error('Erro ao alterar estoque:', error);
            alert('Falha ao atualizar o status de estoque.');
            // Reverte a atualização otimista caso falhe
            setProducts((prev) => prev.map(p => p.id === id ? { ...p, em_estoque: currentStatus } : p));
        } finally {
            setTogglingIds((prev) => prev.filter((item) => item !== id));
        }
    };

    const toggleProntaEntrega = async (prod: Product) => {
        if (togglingIds.includes(prod.id)) return;
        const currentStatus = isProntaEntrega(prod);
        const newStatus = !currentStatus;
        const previousTags = Array.isArray(prod.tags) ? prod.tags : [];
        const updatedTags = applyProntaEntregaToTags(previousTags, newStatus);

        setTogglingIds((prev) => [...prev, prod.id]);
        setProducts((prev) => prev.map(p => p.id === prod.id ? { ...p, tags: updatedTags } : p));

        try {
            const result = await setProductProntaEntrega(prod.id, newStatus);
            if (!result.success) throw new Error(result.error);
        } catch (error: any) {
            console.error('Erro ao alterar modalidade de entrega:', error);
            alert('Falha ao atualizar a modalidade de entrega.');
            setProducts((prev) => prev.map(p => p.id === prod.id ? { ...p, tags: previousTags } : p));
        } finally {
            setTogglingIds((prev) => prev.filter((item) => item !== prod.id));
        }
    };

    const handleSyncCache = async () => {
        setSyncingCache(true);
        try {
            const res = await revalidateProductCache();
            if (res.success) {
                alert('Cache da loja e do site sincronizado com sucesso! Todas as páginas foram atualizadas.');
            } else {
                alert(`Erro ao sincronizar cache: ${res.error}`);
            }
        } catch (err: any) {
            alert(`Falha na sincronização: ${err.message}`);
        } finally {
            setSyncingCache(false);
        }
    };

    return (
        <div className="admin-container" style={{ paddingBottom: '100px' }}>
            <div className="admin-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
                <div>
                    <h1 style={{ color: 'white', margin: 0, fontSize: '1.5rem' }}>Gestão Gringa Style</h1>
                    <p style={{ color: '#888', fontSize: '0.8rem' }}>{products.length} itens no inventário</p>
                </div>
                <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                    <button
                        type="button"
                        onClick={handleSyncCache}
                        disabled={syncingCache}
                        style={{
                            borderRadius: '50px',
                            padding: '10px 18px',
                            background: '#222',
                            border: '1px solid #444',
                            color: '#FFA500',
                            cursor: syncingCache ? 'not-allowed' : 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '8px',
                            fontSize: '0.85rem',
                            fontWeight: 600
                        }}
                        title="Força a atualização imediata de todo o cache do site e vitrine"
                    >
                        <RefreshCw size={16} className={syncingCache ? "animate-spin" : ""} />
                        <span>{syncingCache ? 'Sincronizando...' : 'Sincronizar Site'}</span>
                    </button>
                    <button className="btn-admin btn-adicionar" onClick={() => openModal()} style={{ borderRadius: '50px', padding: '10px 20px' }}>
                        <Plus size={18} /> <span>Novo</span>
                    </button>
                </div>
            </div>

            {(schemaStatus?.missingMigration || schemaStatus?.missingLogisticsMigration) && (
                <div
                    style={{
                        background: 'rgba(248, 113, 113, 0.12)',
                        border: '1px solid rgba(248, 113, 113, 0.45)',
                        borderRadius: '10px',
                        padding: '14px 16px',
                        marginBottom: '18px',
                        color: '#fca5a5',
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: '12px',
                        fontSize: '0.88rem',
                        lineHeight: 1.5,
                    }}
                >
                    <AlertTriangle size={20} style={{ flexShrink: 0, marginTop: '2px', color: '#f87171' }} />
                    <div>
                        <strong style={{ color: '#f87171', display: 'block', marginBottom: '2px' }}>
                            Migração SQL do Merchant pendente no Supabase
                        </strong>
                        <span>
                            {schemaStatus.missingMigration && (
                                <>
                                    Aplique <code>20261130000000_merchant_2_0_commercial_fields.sql</code> para atributos comerciais e datas promocionais
                                    {schemaStatus.missingLogisticsMigration ? '; ' : '.'}
                                </>
                            )}
                            {schemaStatus.missingLogisticsMigration && (
                                <>
                                    Aplique <code>20261201000000_merchant_2_1_logistics_and_policies.sql</code> para frete, dimensões, trânsito e políticas regionais.
                                </>
                            )}
                        </span>
                    </div>
                </div>
            )}

            {loading && products.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '100px 20px', color: 'white' }}>
                    <Loader2 className="animate-spin" style={{ margin: '0 auto' }} size={40} />
                    <p style={{ marginTop: '10px' }}>Sincronizando banco de dados...</p>
                </div>
            ) : error ? (
                <div style={{ background: '#300', border: '1px solid red', padding: '20px', borderRadius: '10px', color: '#ff8888', textAlign: 'center' }}>
                    <AlertCircle style={{ margin: '0 auto 10px' }} />
                    <p>{error}</p>
                    <button onClick={() => fetchProducts()} style={{ marginTop: '10px', background: 'red', color: 'white', border: 'none', padding: '5px 15px', borderRadius: '5px', cursor: 'pointer' }}>Recarregar</button>
                </div>
            ) : products.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '80px 20px', color: '#666', border: '2px dashed #222', borderRadius: '15px' }}>
                    <Package size={48} style={{ margin: '0 auto 10px' }} />
                    <p>Nenhum produto encontrado. Adicione o primeiro.</p>
                </div>
            ) : (
                <>
                    <div className="admin-items-list" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                        {products.map(prod => (
                            <div key={prod.id} style={{ background: '#111', padding: '12px 16px', borderRadius: '12px', border: '1px solid #222', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                                <div style={{ flex: 1, minWidth: '220px' }}>
                                    <h3 style={{ margin: 0, color: 'var(--cor-destaque)', fontSize: '1rem' }}>{prod.nome}</h3>
                                    <div style={{ fontSize: '0.82rem', color: '#888', marginTop: '3px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                        {(() => {
                                            const hasPromo = prod.preco_promocional != null && prod.preco_promocional < prod.preco;
                                            if (!hasPromo) {
                                                return <span style={{ color: '#eee' }}>R$ {prod.preco.toFixed(2)}</span>;
                                            }

                                            const now = Date.now();
                                            const start = prod.inicio_promocao ? new Date(prod.inicio_promocao).getTime() : null;
                                            const end = prod.fim_promocao ? new Date(prod.fim_promocao).getTime() : null;

                                            let promoBadge = (
                                                <span style={{ color: '#00ff88', fontWeight: 'bold', background: 'rgba(0, 255, 136, 0.12)', padding: '2px 6px', borderRadius: '4px', border: '1px solid rgba(0, 255, 136, 0.3)' }}>
                                                    Por R$ {prod.preco_promocional!.toFixed(2)} (PROMO)
                                                </span>
                                            );

                                            if (start && now < start) {
                                                promoBadge = (
                                                    <span style={{ color: '#60a5fa', fontWeight: 'bold', background: 'rgba(96, 165, 250, 0.12)', padding: '2px 6px', borderRadius: '4px', border: '1px solid rgba(96, 165, 250, 0.3)' }} title={`Inicia em ${new Date(start).toLocaleString('pt-BR')}`}>
                                                        ⏳ Agendado (Por R$ {prod.preco_promocional!.toFixed(2)})
                                                    </span>
                                                );
                                            } else if (end && now > end) {
                                                promoBadge = (
                                                    <span style={{ color: '#9ca3af', fontWeight: 'bold', background: 'rgba(156, 163, 175, 0.12)', padding: '2px 6px', borderRadius: '4px', border: '1px solid rgba(156, 163, 175, 0.3)' }} title={`Expirou em ${new Date(end).toLocaleString('pt-BR')}`}>
                                                        ⌛ Promoção Expirada
                                                    </span>
                                                );
                                            } else if (start || end) {
                                                promoBadge = (
                                                    <span style={{ color: '#00ff88', fontWeight: 'bold', background: 'rgba(0, 255, 136, 0.12)', padding: '2px 6px', borderRadius: '4px', border: '1px solid rgba(0, 255, 136, 0.3)' }} title={end ? `Válida até ${new Date(end).toLocaleString('pt-BR')}` : undefined}>
                                                        🔥 Em Promoção (Por R$ {prod.preco_promocional!.toFixed(2)})
                                                    </span>
                                                );
                                            }

                                            return (
                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                                                    <span style={{ textDecoration: 'line-through', color: '#777' }}>R$ {prod.preco.toFixed(2)}</span>
                                                    {promoBadge}
                                                </span>
                                            );
                                        })()}
                                        {prod.preco_pix ? <span style={{ color: '#00d2ff' }}>| PIX R$ {prod.preco_pix.toFixed(2)}</span> : null}
                                        {!prod.em_estoque ? (
                                            <span style={{ color: '#f87171', fontWeight: 600 }}>| Esgotado</span>
                                        ) : isProntaEntrega(prod) ? (
                                            <span style={{ color: '#4ade80', fontWeight: 600 }}>| ⚡ Pronta Entrega</span>
                                        ) : (
                                            <span style={{ color: '#FFA500', fontWeight: 600 }}>| 📦 Sob Encomenda</span>
                                        )}
                                        <span
                                            style={{
                                                fontSize: '0.68rem',
                                                fontWeight: 700,
                                                padding: '2px 7px',
                                                borderRadius: '999px',
                                                background: prod.merchant_enabled !== false ? 'rgba(74, 222, 128, 0.12)' : 'rgba(156, 163, 175, 0.12)',
                                                border: prod.merchant_enabled !== false ? '1px solid rgba(74, 222, 128, 0.35)' : '1px solid rgba(156, 163, 175, 0.3)',
                                                color: prod.merchant_enabled !== false ? '#4ade80' : '#9ca3af',
                                            }}
                                        >
                                            {prod.merchant_enabled !== false ? 'Merchant ON' : 'Merchant OFF'}
                                        </span>
                                    </div>
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '2px' }}>
                                        <label className="switch" style={{ transform: 'scale(0.68)', cursor: 'pointer' }} title="Alternar entre Sob Encomenda e Pronta Entrega">
                                            <input
                                                type="checkbox"
                                                checked={isProntaEntrega(prod)}
                                                disabled={togglingIds.includes(prod.id)}
                                                onChange={() => toggleProntaEntrega(prod)}
                                                aria-label={`Pronta entrega para ${prod.nome}`}
                                            />
                                            <span className="slider"></span>
                                        </label>
                                        <span style={{ fontSize: '0.65rem', color: isProntaEntrega(prod) ? '#4ade80' : '#ffb347', fontWeight: 600, whiteSpace: 'nowrap' }}>
                                            {isProntaEntrega(prod) ? 'Pronta Entrega' : 'Sob Encomenda'}
                                        </span>
                                    </div>
                                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '2px' }}>
                                        <label className="switch" style={{ transform: 'scale(0.68)', cursor: 'pointer' }} title="Alternar disponibilidade para compra">
                                            <input
                                                type="checkbox"
                                                checked={prod.em_estoque}
                                                disabled={togglingIds.includes(prod.id)}
                                                onChange={() => toggleStock(prod.id, prod.em_estoque)}
                                                aria-label={`Disponibilidade para ${prod.nome}`}
                                            />
                                            <span className="slider"></span>
                                        </label>
                                        <span style={{ fontSize: '0.65rem', color: prod.em_estoque ? '#aaa' : '#f87171', fontWeight: 600, whiteSpace: 'nowrap' }}>
                                            {prod.em_estoque ? 'Disponível' : 'Esgotado'}
                                        </span>
                                    </div>
                                    <button onClick={() => openModal(prod)} style={{ background: '#222', border: 'none', color: 'white', padding: '8px', borderRadius: '6px', cursor: 'pointer' }} aria-label={`Editar ${prod.nome}`}><Edit size={16} /></button>
                                    <button onClick={() => handleDelete(prod.id)} style={{ background: '#311', border: 'none', color: '#ff4444', padding: '8px', borderRadius: '6px', cursor: 'pointer' }} aria-label={`Excluir ${prod.nome}`}><Trash2 size={16} /></button>
                                </div>
                            </div>
                        ))}
                    </div>
                </>
            )}

            {showModal && (
                <div className="modal-admin-container visivel" style={{ zIndex: 1000 }}>
                    <div className="modal-admin" style={{ maxHeight: '95vh', overflowY: 'auto', padding: '20px', background: '#111', borderRadius: '15px', width: '95%', maxWidth: '920px' }}>
                        <button className="modal-fechar-btn" onClick={closeModal} style={{ fontSize: '2rem', cursor: 'pointer' }}>&times;</button>
                        <h2 className="titulo-secao" style={{ fontSize: '1.3rem', marginBottom: '14px' }}>{editingProduct ? 'Editar' : 'Novo'} Produto</h2>

                        <div
                            style={{
                                display: 'flex',
                                gap: '8px',
                                marginBottom: '18px',
                                borderBottom: '1px solid #2b2b2b',
                                paddingBottom: '12px',
                                flexWrap: 'wrap',
                            }}
                        >
                            <button
                                type="button"
                                onClick={() => setModalTab('geral')}
                                style={{
                                    padding: '8px 16px',
                                    borderRadius: '8px',
                                    border: modalTab === 'geral' ? '1px solid #FFA500' : '1px solid #333',
                                    background: modalTab === 'geral' ? '#FFA500' : '#222',
                                    color: modalTab === 'geral' ? '#111' : '#e5e7eb',
                                    fontWeight: 700,
                                    fontSize: '0.86rem',
                                    cursor: 'pointer',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '6px',
                                }}
                            >
                                <Package size={15} />
                                <span>Geral</span>
                            </button>

                            <button
                                type="button"
                                onClick={() => setModalTab('merchant')}
                                style={{
                                    padding: '8px 16px',
                                    borderRadius: '8px',
                                    border: modalTab === 'merchant' ? '1px solid #FFA500' : '1px solid #333',
                                    background: modalTab === 'merchant' ? '#FFA500' : '#222',
                                    color: modalTab === 'merchant' ? '#111' : '#e5e7eb',
                                    fontWeight: 700,
                                    fontSize: '0.86rem',
                                    cursor: 'pointer',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '8px',
                                }}
                            >
                                <Store size={15} />
                                <span>Google Merchant</span>
                                {merchantIssueCount > 0 && (
                                    <span
                                        style={{
                                            fontSize: '0.72rem',
                                            fontWeight: 800,
                                            padding: '1px 7px',
                                            borderRadius: '999px',
                                            background: modalTab === 'merchant'
                                                ? '#111'
                                                : merchantLiveDiagnostic.errors.length > 0
                                                  ? 'rgba(248, 113, 113, 0.2)'
                                                  : 'rgba(251, 191, 36, 0.2)',
                                            color: modalTab === 'merchant'
                                                ? '#FFA500'
                                                : merchantLiveDiagnostic.errors.length > 0
                                                  ? '#f87171'
                                                  : '#fbbf24',
                                        }}
                                    >
                                        {merchantIssueCount}
                                    </span>
                                )}
                            </button>

                            <button
                                type="button"
                                onClick={() => setModalTab('previa')}
                                style={{
                                    padding: '8px 16px',
                                    borderRadius: '8px',
                                    border: modalTab === 'previa' ? '1px solid #FFA500' : '1px solid #333',
                                    background: modalTab === 'previa' ? '#FFA500' : '#222',
                                    color: modalTab === 'previa' ? '#111' : '#e5e7eb',
                                    fontWeight: 700,
                                    fontSize: '0.86rem',
                                    cursor: 'pointer',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '6px',
                                }}
                            >
                                <Eye size={15} />
                                <span>Prévia</span>
                            </button>
                        </div>

                        <form onSubmit={handleSave} noValidate style={{ display: 'flex', flexDirection: 'column', gap: '15px' }}>
                            {modalTab === 'geral' && (
                                <>
                            <div className="form-campo">
                                <label>Nome do Item</label>
                                <input type="text" value={nome} onChange={e => setNome(e.target.value)} />
                            </div>

                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '15px' }}>
                                <div className="form-campo">
                                    <label>Preço Base / &quot;De&quot; (R$)</label>
                                    <input type="number" step="0.01" value={preco} onChange={e => setPreco(e.target.value)} placeholder="Ex: 450.00" />
                                    <small style={{ color: '#888', fontSize: '0.75rem', marginTop: '3px', display: 'block' }}>Preço normal do item</small>
                                </div>
                                <div className="form-campo">
                                    <label>Preço Promo / &quot;Por&quot; (R$)</label>
                                    <input type="number" step="0.01" value={precoPromocional} onChange={e => setPrecoPromocional(e.target.value)} placeholder="Ex: 420.00" />
                                    <small style={{ color: '#888', fontSize: '0.75rem', marginTop: '3px', display: 'block' }}>Vazio se não for promo</small>
                                </div>
                                <div className="form-campo">
                                    <label>Preço PIX (Opcional)</label>
                                    <input type="number" step="0.01" value={precoPix} onChange={e => setPrecoPix(e.target.value)} placeholder="Ex: 79.90" />
                                    <small style={{ color: '#888', fontSize: '0.75rem', marginTop: '3px', display: 'block' }}>Valor à vista via PIX</small>
                                </div>
                            </div>

                            {(() => {
                                const pBase = parseFloat(preco.replace(',', '.'));
                                const pPromo = precoPromocional.trim() ? parseFloat(precoPromocional.replace(',', '.')) : null;
                                if (!isNaN(pBase) && pBase > 0 && pPromo !== null && !isNaN(pPromo)) {
                                    if (pPromo < pBase) {
                                        const pct = Math.round(((pBase - pPromo) / pBase) * 100);
                                        return (
                                            <div style={{ background: 'rgba(0, 255, 136, 0.08)', border: '1px solid rgba(0, 255, 136, 0.4)', padding: '10px 14px', borderRadius: '8px', color: '#00ff88', fontSize: '0.85rem' }}>
                                                ✨ <strong>Promoção Ativa na Loja:</strong> De <del style={{ color: '#888' }}>R$ {pBase.toFixed(2)}</del> por <strong>R$ {pPromo.toFixed(2)}</strong> ({pct}% OFF na vitrine)
                                            </div>
                                        );
                                    } else {
                                        return (
                                            <div style={{ background: 'rgba(255, 165, 0, 0.1)', border: '1px solid rgba(255, 165, 0, 0.5)', padding: '10px 14px', borderRadius: '8px', color: '#ffb347', fontSize: '0.85rem' }}>
                                                ⚠️ <strong>Atenção:</strong> Para ativar o desconto, o Preço Promo (Por) deve ser <strong>menor</strong> que o Preço Base (De R$ {pBase.toFixed(2)}).
                                            </div>
                                        );
                                    }
                                }
                                return null;
                            })()}

                            <div className="form-campo" style={{ background: '#181818', padding: '14px', borderRadius: '10px', border: '1px solid #2b2b2b' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', margin: 0, fontWeight: 600, fontSize: '0.9rem', color: '#eee' }}>
                                        <input
                                            type="checkbox"
                                            checked={temAgendamentoPromo}
                                            onChange={e => {
                                                const checked = e.target.checked;
                                                setTemAgendamentoPromo(checked);
                                                if (!checked) {
                                                    setInicioPromocao('');
                                                    setFimPromocao('');
                                                }
                                            }}
                                            style={{ width: '16px', height: '16px', cursor: 'pointer' }}
                                        />
                                        <span>📅 Agendar Período da Promoção (Opcional)</span>
                                    </label>
                                    {temAgendamentoPromo && (inicioPromocao || fimPromocao) && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setInicioPromocao('');
                                                setFimPromocao('');
                                            }}
                                            style={{ background: 'transparent', border: 'none', color: '#ff7777', fontSize: '0.75rem', cursor: 'pointer', textDecoration: 'underline' }}
                                        >
                                            Limpar datas
                                        </button>
                                    )}
                                </div>

                                {temAgendamentoPromo && (
                                    <>
                                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginTop: '12px' }}>
                                            <div className="form-campo" style={{ margin: 0 }}>
                                                <label style={{ fontSize: '0.8rem', color: '#aaa', marginBottom: '4px', display: 'block' }}>Data e Hora de Início</label>
                                                <input
                                                    type="datetime-local"
                                                    value={inicioPromocao}
                                                    onChange={e => setInicioPromocao(e.target.value)}
                                                    style={{ background: '#111', color: '#fff', border: '1px solid #444', borderRadius: '6px', padding: '8px', width: '100%', fontSize: '0.85rem' }}
                                                />
                                            </div>
                                            <div className="form-campo" style={{ margin: 0 }}>
                                                <label style={{ fontSize: '0.8rem', color: '#aaa', marginBottom: '4px', display: 'block' }}>Data e Hora de Término</label>
                                                <input
                                                    type="datetime-local"
                                                    value={fimPromocao}
                                                    onChange={e => setFimPromocao(e.target.value)}
                                                    style={{ background: '#111', color: '#fff', border: '1px solid #444', borderRadius: '6px', padding: '8px', width: '100%', fontSize: '0.85rem' }}
                                                />
                                            </div>
                                        </div>
                                        <small style={{ color: '#888', fontSize: '0.75rem', marginTop: '8px', display: 'block' }}>
                                            💡 Se deixar as datas em branco, o preço promocional valerá imediatamente e sem data de término.
                                        </small>
                                    </>
                                )}
                            </div>

                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '15px' }}>
                                <div className="form-campo">
                                    <label>Categoria</label>
                                    <select value={categoriaId} onChange={e => setCategoriaId(e.target.value)}>
                                        <option value="">Selecionar...</option>
                                        {categories.map(cat => <option key={cat.id} value={cat.id}>{cat.nome}</option>)}
                                    </select>
                                </div>
                                <div className="form-campo">
                                    <label>Disponível para Compra?</label>
                                    <div style={{ display: 'flex', alignItems: 'center', height: '45px' }}>
                                        <label className="switch" style={{ cursor: 'pointer' }}>
                                            <input type="checkbox" checked={em_estoque} onChange={e => setEmEstoque(e.target.checked)} />
                                            <span className="slider"></span>
                                        </label>
                                        <span style={{ marginLeft: '10px', fontSize: '0.9rem', color: em_estoque ? '#eee' : '#f87171' }}>
                                            {em_estoque ? 'Disponível' : 'Fora de Estoque / Esgotado'}
                                        </span>
                                    </div>
                                </div>
                            </div>

                            <div className="form-campo" style={{ background: '#181818', padding: '12px 14px', borderRadius: '10px', border: '1px solid #2b2b2b' }}>
                                <label style={{ marginBottom: '6px', display: 'block' }}>Modalidade de Envio</label>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                                    <label className="switch" style={{ cursor: 'pointer' }}>
                                        <input type="checkbox" checked={prontaEntrega} onChange={e => setProntaEntrega(e.target.checked)} />
                                        <span className="slider"></span>
                                    </label>
                                    <span style={{ fontSize: '0.92rem', fontWeight: 600, color: prontaEntrega ? '#4ade80' : '#ffb347' }}>
                                        {prontaEntrega ? '⚡ Pronta Entrega (envio imediato)' : '📦 Sob Encomenda (Padrão)'}
                                    </span>
                                </div>
                            </div>

                            <div className="form-campo">
                                <label>Descrição Curta</label>
                                <textarea value={descricao} onChange={e => setDescricao(e.target.value)} rows={3} />
                            </div>

                            <div className="form-campo">
                                <label><Tag size={14} /> Tags (separadas por vírgula)</label>
                                <input type="text" value={tags} onChange={e => setTags(e.target.value)} placeholder="ex: tig, protecao, mascara" />
                            </div>

                            <div style={{ background: '#1a1a1a', padding: '15px', borderRadius: '10px', border: '1px solid #333' }}>
                                <h4 style={{ margin: '0 0 10px 0', fontSize: '0.9rem', color: '#888' }}><Settings2 size={14} /> Variantes (Opcional)</h4>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.5fr', gap: '10px' }}>
                                    <input type="text" value={variantTipo} onChange={e => setVariantTipo(e.target.value)} placeholder="Tipo (ex: Tamanho)" style={{ fontSize: '0.8rem' }} />
                                    <input type="text" value={variantOpcoes} onChange={e => setVariantOpcoes(e.target.value)} placeholder="Opções (P, M, G)" style={{ fontSize: '0.8rem' }} />
                                </div>

                                {visualVariantKeys.length > 1 && (
                                    <div style={{ marginTop: '14px', paddingTop: '12px', borderTop: '1px solid #2b2b2b' }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px', gap: '8px', flexWrap: 'wrap' }}>
                                            <span style={{ fontSize: '0.82rem', fontWeight: 700, color: '#e5e7eb' }}>
                                                Fotos por Opção Visual (Loja + Google Merchant)
                                            </span>
                                            <span style={{ fontSize: '0.74rem', color: '#fbbf24', fontWeight: 600 }}>
                                                {visualVariantKeys.filter((k) => Boolean(resolveVariantImageUrl({ tipo: variantTipo.trim(), opcoes: parsedVariantOptions, imagens: variantImagens }, k))).length}/{visualVariantKeys.length} vinculadas
                                            </span>
                                        </div>
                                        {isModelAndSizeVariantType(variantTipo.trim()) && (
                                            <p style={{ margin: '0 0 10px 0', fontSize: '0.74rem', color: '#9ca3af' }}>
                                                Vincula 1 foto por modelo — aplicada automaticamente a todos os tamanhos desse modelo.
                                            </p>
                                        )}
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                            {visualVariantKeys.map((visualKey) => {
                                                const linkedUrl = resolveVariantImageUrl(
                                                    { tipo: variantTipo.trim(), opcoes: parsedVariantOptions, imagens: variantImagens },
                                                    visualKey
                                                );
                                                const isPickerOpen = activeVariantPhotoKey === visualKey;
                                                return (
                                                    <div key={visualKey} style={{ background: '#121212', border: '1px solid #2a2a2a', borderRadius: '8px', padding: '8px 10px' }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                                                {linkedUrl ? (
                                                                    <Image
                                                                        src={getProxiedImageUrl(linkedUrl)}
                                                                        alt={`Foto da opção ${visualKey}`}
                                                                        width={36}
                                                                        height={36}
                                                                        unoptimized
                                                                        style={{ width: '36px', height: '36px', objectFit: 'cover', borderRadius: '4px', border: '1px solid #4ade80' }}
                                                                    />
                                                                ) : (
                                                                    <div style={{ width: '36px', height: '36px', borderRadius: '4px', border: '1px dashed #444', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.65rem', color: '#666' }}>
                                                                        —
                                                                    </div>
                                                                )}
                                                                <div>
                                                                    <div style={{ fontSize: '0.82rem', fontWeight: 600, color: '#f3f4f6' }}>{visualKey}</div>
                                                                    <div style={{ fontSize: '0.72rem', color: linkedUrl ? '#4ade80' : '#f59e0b' }}>
                                                                        {linkedUrl ? 'Foto vinculada' : 'Sem foto vinculada'}
                                                                    </div>
                                                                </div>
                                                            </div>
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => setActiveVariantPhotoKey(isPickerOpen ? null : visualKey)}
                                                                    style={{ background: '#262626', border: '1px solid #404040', color: '#e5e7eb', padding: '5px 10px', borderRadius: '6px', fontSize: '0.74rem', cursor: 'pointer' }}
                                                                >
                                                                    {isPickerOpen ? 'Fechar' : linkedUrl ? 'Trocar foto' : 'Escolher foto'}
                                                                </button>
                                                                {linkedUrl && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => {
                                                                            setVariantImagens((prev) => {
                                                                                const next = { ...prev };
                                                                                delete next[visualKey];
                                                                                return next;
                                                                            });
                                                                        }}
                                                                        style={{ background: 'transparent', border: '1px solid #522', color: '#f87171', padding: '5px 8px', borderRadius: '6px', fontSize: '0.74rem', cursor: 'pointer' }}
                                                                    >
                                                                        Limpar
                                                                    </button>
                                                                )}
                                                            </div>
                                                        </div>

                                                        {isPickerOpen && (
                                                            <div style={{ marginTop: '10px', paddingTop: '10px', borderTop: '1px solid #262626' }}>
                                                                {existingImageOptions.length === 0 ? (
                                                                    <div style={{ fontSize: '0.74rem', color: '#9ca3af' }}>
                                                                        Adicione e salve fotos da galeria abaixo para poder vincular a esta opção.
                                                                    </div>
                                                                ) : (
                                                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, minmax(0, 1fr))', gap: '6px' }}>
                                                                        {existingImageOptions.map((imgUrl, idx) => {
                                                                            const isSelected = linkedUrl === imgUrl;
                                                                            return (
                                                                                <button
                                                                                    key={`${visualKey}-img-${idx}`}
                                                                                    type="button"
                                                                                    title={`Selecionar Foto #${idx + 1} para ${visualKey}`}
                                                                                    onClick={() => {
                                                                                        setVariantImagens((prev) => ({ ...prev, [visualKey]: imgUrl }));
                                                                                        setActiveVariantPhotoKey(null);
                                                                                    }}
                                                                                    style={{
                                                                                        position: 'relative',
                                                                                        padding: 0,
                                                                                        borderRadius: '6px',
                                                                                        overflow: 'hidden',
                                                                                        border: isSelected ? '2px solid #4ade80' : '1px solid #333',
                                                                                        background: '#000',
                                                                                        cursor: 'pointer',
                                                                                        aspectRatio: '1/1',
                                                                                    }}
                                                                                >
                                                                                    <Image
                                                                                        src={getProxiedImageUrl(imgUrl)}
                                                                                        alt={`Foto #${idx + 1}`}
                                                                                        width={80}
                                                                                        height={80}
                                                                                        unoptimized
                                                                                        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                                                                                    />
                                                                                    <span style={{ position: 'absolute', bottom: '2px', left: '2px', background: 'rgba(0,0,0,0.75)', color: '#fff', fontSize: '0.62rem', padding: '1px 4px', borderRadius: '3px' }}>
                                                                                        #{idx + 1}
                                                                                    </span>
                                                                                </button>
                                                                            );
                                                                        })}
                                                                    </div>
                                                                )}
                                                            </div>
                                                        )}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </div>
                                )}
                            </div>

                            <div className="form-campo">
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                                    <label>Imagens/Vídeos ({existingMedia.length + mediaFiles.length})</label>
                                    {existingMedia.length > 0 && (
                                        <button type="button" onClick={clearAllExistingMedia} style={{ background: '#ff4444', color: 'white', border: 'none', padding: '4px 8px', borderRadius: '4px', fontSize: '0.7rem', cursor: 'pointer' }}>Resetar Fotos</button>
                                    )}
                                </div>
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px', background: '#000', padding: '8px', borderRadius: '8px' }}>
                                    {existingMedia.map((url, i) => (
                                        <div key={`ex-${i}`} style={{ position: 'relative', aspectRatio: '1/1' }}>
                                            <Image src={getProxiedImageUrl(url)} alt="Imagem do produto" width={160} height={160} unoptimized style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: '4px', border: '1px solid var(--cor-destaque)' }} />
                                            <button type="button" onClick={() => removeExistingMedia(url)} style={{ position: 'absolute', top: '-5px', right: '-5px', background: 'red', borderRadius: '50%', color: 'white', border: 'none', width: '18px', height: '18px', fontSize: '10px', cursor: 'pointer' }}>&times;</button>
                                        </div>
                                    ))}
                                    {mediaPreviews.map((url, i) => (
                                        <div key={`nw-${i}`} style={{ position: 'relative', aspectRatio: '1/1' }}>
                                            <Image src={url} alt="Pré-visualização da imagem" width={160} height={160} unoptimized style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: '4px', border: '1px solid #00ff88', opacity: 0.8 }} />
                                            <button type="button" onClick={() => removeNewMedia(i)} style={{ position: 'absolute', top: '-5px', right: '-5px', background: '#00ff88', borderRadius: '50%', color: 'black', border: 'none', width: '18px', height: '18px', fontSize: '10px', cursor: 'pointer' }}>&times;</button>
                                        </div>
                                    ))}
                                    <label style={{ border: '1px dashed #444', borderRadius: '4px', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', aspectRatio: '1/1' }}>
                                        <input type="file" multiple accept="image/*,video/*" onChange={handleFileChange} style={{ display: 'none' }} />
                                        <Plus size={20} color="#666" />
                                    </label>
                                </div>
                            </div>
                                </>
                            )}

                            {(modalTab === 'merchant' || modalTab === 'previa') && (
                                <ProductMerchantTab
                                    mode={modalTab}
                                    state={merchantState}
                                    onChange={(patch) => setMerchantState((prev) => ({ ...prev, ...patch }))}
                                    draftProduct={draftMerchantProduct}
                                    mediaOptions={existingMedia}
                                    categoryName={selectedCategory?.nome ?? null}
                                    missingMigration={Boolean(schemaStatus?.missingMigration)}
                                    missingLogisticsMigration={Boolean(schemaStatus?.missingLogisticsMigration)}
                                    shippingPolicies={shippingPolicies}
                                />
                            )}

                            <div style={{ display: 'flex', gap: '10px', marginTop: '10px' }}>
                                <button type="button" onClick={closeModal} className="btn-admin" style={{ flex: 1, background: '#333', cursor: 'pointer' }}>Cancelar</button>
                                <button type="submit" className="btn-admin" style={{ flex: 2, background: 'var(--cor-destaque)', color: 'black', fontWeight: 'bold', cursor: 'pointer' }} disabled={loading}>
                                    {loading ? 'A Guardar...' : 'Salvar Alterações'}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </div>
    );
}