export type Json =
    | string
    | number
    | boolean
    | null
    | { [key: string]: Json | undefined }
    | Json[]

export interface Database {
    public: {
        Tables: {
            produtos: {
                Row: {
                    id: number
                    created_at: string
                    updated_at: string | null
                    nome: string
                    slug: string
                    descricao: string
                    preco: number
                    preco_promocional: number | null
                    preco_pix: number | null
                    categoria_id: number | null
                    tags: string[] | null
                    em_estoque: boolean
                    imagens: string[] | null
                    media_urls: string[] | null
                    video: string | null
                    variants: Json | null
                    produtos_relacionados_ids: number[] | null
                    inicio_promocao: string | null
                    fim_promocao: string | null
                    brand: string | null
                    gtin: string | null
                    mpn: string | null
                    identifier_exists: boolean | null
                    condition: string | null
                    manufacturer: string | null
                    google_product_category: string | null
                    product_type: string | null
                    merchant_title: string | null
                    merchant_description: string | null
                    merchant_enabled: boolean
                    merchant_image_url: string | null
                    availability: string | null
                    availability_date: string | null
                    min_handling_time: number | null
                    max_handling_time: number | null
                    shipping_label: string | null
                    color: string | null
                    size: string | null
                    gender: string | null
                    age_group: string | null
                    material: string | null
                    pattern: string | null
                    item_group_id: string | null
                    weight: number | null
                    custom_label_0: string | null
                    custom_label_1: string | null
                    custom_label_2: string | null
                    custom_label_3: string | null
                    custom_label_4: string | null
                    shipping_mode: string | null
                    shipping_rate: number | null
                    shipping_length: number | null
                    shipping_width: number | null
                    shipping_height: number | null
                    min_transit_time: number | null
                    max_transit_time: number | null
                    shipping_policy_id: string | null
                }
                Insert: {
                    id?: number
                    created_at?: string
                    updated_at?: string | null
                    nome: string
                    slug: string
                    descricao: string
                    preco: number
                    preco_promocional?: number | null
                    preco_pix?: number | null
                    categoria_id?: number | null
                    tags?: string[] | null
                    em_estoque?: boolean
                    imagens?: string[] | null
                    media_urls?: string[] | null
                    video?: string | null
                    variants?: Json | null
                    produtos_relacionados_ids?: number[] | null
                    inicio_promocao?: string | null
                    fim_promocao?: string | null
                    brand?: string | null
                    gtin?: string | null
                    mpn?: string | null
                    identifier_exists?: boolean | null
                    condition?: string | null
                    manufacturer?: string | null
                    google_product_category?: string | null
                    product_type?: string | null
                    merchant_title?: string | null
                    merchant_description?: string | null
                    merchant_enabled?: boolean
                    merchant_image_url?: string | null
                    availability?: string | null
                    availability_date?: string | null
                    min_handling_time?: number | null
                    max_handling_time?: number | null
                    shipping_label?: string | null
                    color?: string | null
                    size?: string | null
                    gender?: string | null
                    age_group?: string | null
                    material?: string | null
                    pattern?: string | null
                    item_group_id?: string | null
                    weight?: number | null
                    custom_label_0?: string | null
                    custom_label_1?: string | null
                    custom_label_2?: string | null
                    custom_label_3?: string | null
                    custom_label_4?: string | null
                    shipping_mode?: string | null
                    shipping_rate?: number | null
                    shipping_length?: number | null
                    shipping_width?: number | null
                    shipping_height?: number | null
                    min_transit_time?: number | null
                    max_transit_time?: number | null
                    shipping_policy_id?: string | null
                }
                Update: {
                    id?: number
                    created_at?: string
                    updated_at?: string | null
                    nome?: string
                    slug?: string
                    descricao?: string
                    preco?: number
                    preco_promocional?: number | null
                    preco_pix?: number | null
                    categoria_id?: number | null
                    tags?: string[] | null
                    em_estoque?: boolean
                    imagens?: string[] | null
                    media_urls?: string[] | null
                    video?: string | null
                    variants?: Json | null
                    produtos_relacionados_ids?: number[] | null
                    inicio_promocao?: string | null
                    fim_promocao?: string | null
                    brand?: string | null
                    gtin?: string | null
                    mpn?: string | null
                    identifier_exists?: boolean | null
                    condition?: string | null
                    manufacturer?: string | null
                    google_product_category?: string | null
                    product_type?: string | null
                    merchant_title?: string | null
                    merchant_description?: string | null
                    merchant_enabled?: boolean
                    merchant_image_url?: string | null
                    availability?: string | null
                    availability_date?: string | null
                    min_handling_time?: number | null
                    max_handling_time?: number | null
                    shipping_label?: string | null
                    color?: string | null
                    size?: string | null
                    gender?: string | null
                    age_group?: string | null
                    material?: string | null
                    pattern?: string | null
                    item_group_id?: string | null
                    weight?: number | null
                    custom_label_0?: string | null
                    custom_label_1?: string | null
                    custom_label_2?: string | null
                    custom_label_3?: string | null
                    custom_label_4?: string | null
                    shipping_mode?: string | null
                    shipping_rate?: number | null
                    shipping_length?: number | null
                    shipping_width?: number | null
                    shipping_height?: number | null
                    min_transit_time?: number | null
                    max_transit_time?: number | null
                    shipping_policy_id?: string | null
                }
            }
            shipping_policies: {
                Row: {
                    id: string
                    name: string
                    shipping_label: string
                    shipping_mode: string
                    default_rate: number | null
                    default_min_transit_time: number | null
                    default_max_transit_time: number | null
                    regional_rates: Json
                    notes: string | null
                    active: boolean
                    created_at: string
                    updated_at: string
                }
                Insert: {
                    id?: string
                    name: string
                    shipping_label: string
                    shipping_mode?: string
                    default_rate?: number | null
                    default_min_transit_time?: number | null
                    default_max_transit_time?: number | null
                    regional_rates?: Json
                    notes?: string | null
                    active?: boolean
                    created_at?: string
                    updated_at?: string
                }
                Update: {
                    id?: string
                    name?: string
                    shipping_label?: string
                    shipping_mode?: string
                    default_rate?: number | null
                    default_min_transit_time?: number | null
                    default_max_transit_time?: number | null
                    regional_rates?: Json
                    notes?: string | null
                    active?: boolean
                    created_at?: string
                    updated_at?: string
                }
            }
            campanhas: {
                Row: {
                    id: number
                    created_at: string
                    nome_campanha: string
                    banner_url: string | null
                    aviso_deslizante_texto: string | null
                    cor_fundo: string
                    cor_texto: string
                    cor_destaque: string
                    data_inicio: string | null
                    data_fim: string | null
                    tipo_desconto: 'percentual' | 'fixo' | null
                    valor_desconto: number | null
                    produtos_aplicaveis: number[] | null
                    aplicar_em_todos: boolean
                    produtos_descontos?: Json | null
                }
                Insert: {
                    id?: number
                    created_at?: string
                    nome_campanha: string
                    banner_url?: string | null
                    aviso_deslizante_texto?: string | null
                    cor_fundo?: string
                    cor_texto?: string
                    cor_destaque?: string
                    data_inicio?: string | null
                    data_fim?: string | null
                    tipo_desconto?: 'percentual' | 'fixo' | null
                    valor_desconto?: number | null
                    produtos_aplicaveis?: number[] | null
                    aplicar_em_todos?: boolean
                    produtos_descontos?: Json | null
                }
                Update: {
                    id?: number
                    created_at?: string
                    nome_campanha?: string
                    banner_url?: string | null
                    aviso_deslizante_texto?: string | null
                    cor_fundo?: string
                    cor_texto?: string
                    cor_destaque?: string
                    data_inicio?: string | null
                    data_fim?: string | null
                    tipo_desconto?: 'percentual' | 'fixo' | null
                    valor_desconto?: number | null
                    produtos_aplicaveis?: number[] | null
                    aplicar_em_todos?: boolean
                    produtos_descontos?: Json | null
                }
            }
            configuracoes_site: {
                Row: {
                    id: number
                    campanha_ativa_id: number | null
                }
                Insert: {
                    id?: number
                    campanha_ativa_id?: number | null
                }
                Update: {
                    id?: number
                    campanha_ativa_id?: number | null
                }
            }
            categorias: {
                Row: {
                    id: number
                    created_at: string
                    nome: string
                }
                Insert: {
                    id?: number
                    created_at?: string
                    nome: string
                }
                Update: {
                    id?: number
                    created_at?: string
                    nome?: string
                }
            }
            rifas: {
                Row: {
                    id: number
                    created_at: string
                    nome_premio: string
                    descricao: string
                    preco_numero: number
                    preco_numero_desconto_quantidade: number | null
                    preco_numero_desconto: number | null
                    total_numeros: number
                    status: 'ativa' | 'finalizada' | 'cancelada'
                    imagem_premio_url: string | null
                    data_sorteio: string | null
                    numeros_vendidos: number[] | null
                    numeros_reservados: number[] | null
                    numero_vencedor: number | null
                }
                Insert: {
                    id?: number
                    created_at?: string
                    nome_premio: string
                    descricao: string
                    preco_numero: number
                    preco_numero_desconto_quantidade?: number | null
                    preco_numero_desconto?: number | null
                    total_numeros: number
                    status?: 'ativa' | 'finalizada' | 'cancelada'
                    imagem_premio_url?: string | null
                    data_sorteio?: string | null
                    numeros_vendidos?: number[] | null
                    numeros_reservados?: number[] | null
                    numero_vencedor?: number | null
                }
                Update: {
                    id?: number
                    created_at?: string
                    nome_premio?: string
                    descricao?: string
                    preco_numero?: number
                    preco_numero_desconto_quantidade?: number | null
                    preco_numero_desconto?: number | null
                    total_numeros?: number
                    status?: 'ativa' | 'finalizada' | 'cancelada'
                    imagem_premio_url?: string | null
                    data_sorteio?: string | null
                    numeros_vendidos?: number[] | null
                    numeros_reservados?: number[] | null
                    numero_vencedor?: number | null
                }
            }
            participantes_rifa: {
                Row: {
                    id: number
                    created_at: string
                    rifa_id: number
                    nome: string
                    telefone: string
                    numeros_escolhidos: number[]
                    status_pagamento: 'pendente' | 'pago' | 'cancelado'
                    total_pago: number
                }
                Insert: {
                    id?: number
                    created_at?: string
                    rifa_id: number
                    nome: string
                    telefone: string
                    numeros_escolhidos: number[]
                    status_pagamento?: 'pendente' | 'pago' | 'cancelado'
                    total_pago: number
                }
                Update: {
                    id?: number
                    created_at?: string
                    rifa_id?: number
                    nome?: string
                    telefone?: string
                    numeros_escolhidos?: number[]
                    status_pagamento?: 'pendente' | 'pago' | 'cancelado'
                    total_pago?: number
                }
            }
            premios: {
                Row: {
                    id: number
                    created_at: string
                    rifa_id: number
                    ordem: number
                    descricao: string
                    imagem_url: string | null
                    vencedor_nome: string | null
                    vencedor_numero: number | null
                    vencedor_telefone: string | null
                }
                Insert: {
                    id?: number
                    created_at?: string
                    rifa_id: number
                    ordem: number
                    descricao: string
                    imagem_url?: string | null
                    vencedor_nome?: string | null
                    vencedor_numero?: number | null
                    vencedor_telefone?: string | null
                }
                Update: {
                    id?: number
                    created_at?: string
                    rifa_id?: number
                    ordem?: number
                    descricao?: string
                    imagem_url?: string | null
                    vencedor_nome?: string | null
                    vencedor_numero?: number | null
                    vencedor_telefone?: string | null
                }
            }
            configuracoes: {
                Row: {
                    id: number
                    created_at: string
                    chave: string
                    valor: string
                    descricao: string | null
                }
                Insert: {
                    id?: number
                    created_at?: string
                    chave: string
                    valor: string
                    descricao?: string | null
                }
                Update: {
                    id?: number
                    created_at?: string
                    chave?: string
                    valor?: string
                    descricao?: string | null
                }
            }
            notificacoes_push_queue: {
                Row: {
                    id: number
                    created_at: string
                    titulo: string
                    mensagem: string
                    link_url: string | null
                    status: 'rascunho' | 'enviada' | 'falha'
                }
                Insert: {
                    id?: number
                    created_at?: string
                    titulo: string
                    mensagem: string
                    link_url?: string | null
                    status?: 'rascunho' | 'enviada' | 'falha'
                }
                Update: {
                    id?: number
                    created_at?: string
                    titulo?: string
                    mensagem?: string
                    link_url?: string | null
                    status?: 'rascunho' | 'enviada' | 'falha'
                }
            }
            cupons: {
                Row: {
                    id: number
                    created_at: string
                    codigo: string
                    tipo_desconto: 'percentual' | 'fixo'
                    valor_desconto: number
                    ativo: boolean
                    valor_minimo_pedido: number | null
                    data_validade: string | null
                    quantidade_usos: number
                    limite_usos: number | null
                    tipo_aplicacao?: string | null
                    produtos_aplicaveis?: number[] | null
                    metodo_pagamento_restrito?: string | null
                    limite_uso?: number | null
                    usos_atuais?: number | null
                    valor_minimo?: number | null
                }
                Insert: {
                    id?: number
                    created_at?: string
                    codigo: string
                    tipo_desconto: 'percentual' | 'fixo'
                    valor_desconto: number
                    ativo?: boolean
                    valor_minimo_pedido?: number | null
                    data_validade?: string | null
                    quantidade_usos?: number
                    limite_usos?: number | null
                    tipo_aplicacao?: string | null
                    produtos_aplicaveis?: number[] | null
                    metodo_pagamento_restrito?: string | null
                    limite_uso?: number | null
                    usos_atuais?: number | null
                    valor_minimo?: number | null
                }
                Update: {
                    id?: number
                    created_at?: string
                    codigo?: string
                    tipo_desconto?: 'percentual' | 'fixo'
                    valor_desconto?: number
                    ativo?: boolean
                    valor_minimo_pedido?: number | null
                    data_validade?: string | null
                    quantidade_usos?: number
                    limite_usos?: number | null
                    tipo_aplicacao?: string | null
                    produtos_aplicaveis?: number[] | null
                    metodo_pagamento_restrito?: string | null
                    limite_uso?: number | null
                    usos_atuais?: number | null
                    valor_minimo?: number | null
                }
            }
            analytics_sessions: {
                Row: {
                    id: number
                    session_id: string
                    created_at: string
                    start_time: string
                    end_time: string
                    duration: number
                    page_views: number
                    user_agent: string
                    referrer: string
                    device_type: string
                    screen_resolution: string
                    timezone: string
                }
                Insert: {
                    id?: number
                    session_id: string
                    created_at?: string
                    start_time: string
                    end_time: string
                    duration: number
                    page_views: number
                    user_agent: string
                    referrer: string
                    device_type: string
                    screen_resolution: string
                    timezone: string
                }
                Update: {
                    id?: number
                    session_id?: string
                    created_at?: string
                    start_time?: string
                    end_time?: string
                    duration?: number
                    page_views?: number
                    user_agent?: string
                    referrer?: string
                    device_type?: string
                    screen_resolution?: string
                    timezone?: string
                }
            }
            analytics_events: {
                Row: {
                    id: number
                    session_id: string
                    event_type: string
                    event_category: string
                    event_action: string
                    event_label: string | null
                    event_value: number
                    custom_parameters: Json
                    timestamp: string
                    created_at: string
                }
                Insert: {
                    id?: number
                    session_id: string
                    event_type: string
                    event_category: string
                    event_action: string
                    event_label?: string | null
                    event_value?: number
                    custom_parameters?: Json
                    timestamp?: string
                    created_at?: string
                }
                Update: {
                    id?: number
                    session_id?: string
                    event_type?: string
                    event_category?: string
                    event_action?: string
                    event_label?: string | null
                    event_value?: number
                    custom_parameters?: Json
                    timestamp?: string
                    created_at?: string
                }
            }
            analytics_daily_metrics: {
                Row: {
                    id: number
                    date: string
                    total_sessions: number
                    total_page_views: number
                    total_duration: number
                    unique_users: number
                    bounce_rate: number
                    device_types: Json
                    top_pages: Json
                    conversion_rate: number
                    avg_session_duration: number
                    total_revenue: number
                }
                Insert: {
                    id?: number
                    date: string
                    total_sessions?: number
                    total_page_views?: number
                    total_duration?: number
                    unique_users?: number
                    bounce_rate?: number
                    device_types?: Json
                    top_pages?: Json
                    conversion_rate?: number
                    avg_session_duration?: number
                    total_revenue?: number
                }
                Update: {
                    id?: number
                    date?: string
                    total_sessions?: number
                    total_page_views?: number
                    total_duration?: number
                    unique_users?: number
                    bounce_rate?: number
                    device_types?: Json
                    top_pages?: Json
                    conversion_rate?: number
                    avg_session_duration?: number
                    total_revenue?: number
                }
            }
            b2b_assets: {
                Row: {
                    id: string | number
                    created_at: string
                    titulo?: string
                    descricao: string | null
                    tipo?: string
                    url: string
                    tamanho_bytes?: number | null
                    ordem?: number
                    section?: string | null
                    title?: string | null
                    secondary_url?: string | null
                }
                Insert: {
                    id?: string | number
                    created_at?: string
                    titulo?: string
                    descricao?: string | null
                    tipo?: string
                    url: string
                    tamanho_bytes?: number | null
                    ordem?: number
                    section?: string | null
                    title?: string | null
                    secondary_url?: string | null
                }
                Update: {
                    id?: string | number
                    created_at?: string
                    titulo?: string
                    descricao?: string | null
                    tipo?: string
                    url?: string
                    tamanho_bytes?: number | null
                    ordem?: number
                    section?: string | null
                    title?: string | null
                    secondary_url?: string | null
                }
            }
            push_subscriptions: {
                Row: {
                    id: number
                    endpoint: string
                    auth: string
                    p256dh: string
                    user_agent: string | null
                    created_at: string
                }
                Insert: {
                    id?: number
                    endpoint: string
                    auth: string
                    p256dh: string
                    user_agent?: string | null
                    created_at?: string
                }
                Update: {
                    id?: number
                    endpoint?: string
                    auth?: string
                    p256dh?: string
                    user_agent?: string | null
                    created_at?: string
                }
            }
            merchant_integrations: {
                Row: {
                    provider: 'google_merchant' | 'google_search_console' | 'google_analytics' | 'superfrete'
                    enabled: boolean
                    sync_mode: 'xml_primary_api_readonly' | 'xml_primary_api_supplemental' | 'api_primary'
                    merchant_account_id: string | null
                    data_source_id: string | null
                    gsc_site_url: string | null
                    ga4_property_id: string | null
                    config: Json
                    last_fencing_token: number
                    last_synced_account_id: string | null
                    last_attempt_at: string | null
                    last_sync_at: string | null
                    last_complete_sync_at: string | null
                    last_sync_status: 'succeeded' | 'partial' | 'failed' | 'dead_letter' | 'cancelled' | null
                    last_error: string | null
                    created_at: string
                    updated_at: string
                }
                Insert: {
                    provider: 'google_merchant' | 'google_search_console' | 'google_analytics' | 'superfrete'
                    enabled?: boolean
                    sync_mode?: 'xml_primary_api_readonly' | 'xml_primary_api_supplemental' | 'api_primary'
                    merchant_account_id?: string | null
                    data_source_id?: string | null
                    gsc_site_url?: string | null
                    ga4_property_id?: string | null
                    config?: Json
                    last_fencing_token?: number
                    last_synced_account_id?: string | null
                    last_attempt_at?: string | null
                    last_sync_at?: string | null
                    last_complete_sync_at?: string | null
                    last_sync_status?: 'succeeded' | 'partial' | 'failed' | 'dead_letter' | 'cancelled' | null
                    last_error?: string | null
                    created_at?: string
                    updated_at?: string
                }
                Update: {
                    provider?: 'google_merchant' | 'google_search_console' | 'google_analytics' | 'superfrete'
                    enabled?: boolean
                    sync_mode?: 'xml_primary_api_readonly' | 'xml_primary_api_supplemental' | 'api_primary'
                    merchant_account_id?: string | null
                    data_source_id?: string | null
                    gsc_site_url?: string | null
                    ga4_property_id?: string | null
                    config?: Json
                    last_fencing_token?: number
                    last_synced_account_id?: string | null
                    last_attempt_at?: string | null
                    last_sync_at?: string | null
                    last_complete_sync_at?: string | null
                    last_sync_status?: 'succeeded' | 'partial' | 'failed' | 'dead_letter' | 'cancelled' | null
                    last_error?: string | null
                    created_at?: string
                    updated_at?: string
                }
            }
            merchant_sync_jobs: {
                Row: {
                    id: string
                    provider: string
                    job_type: string
                    idempotency_key: string
                    status: 'queued' | 'running' | 'succeeded' | 'partial' | 'failed' | 'dead_letter' | 'cancelled'
                    attempts: number
                    max_attempts: number
                    next_run_at: string
                    lease_owner: string | null
                    lease_expires_at: string | null
                    locked_at: string | null
                    fencing_token: number
                    payload: Json
                    result_summary: Json | null
                    error_message: string | null
                    created_by: string | null
                    created_at: string
                    started_at: string | null
                    finished_at: string | null
                    updated_at: string
                }
                Insert: {
                    id?: string
                    provider: string
                    job_type: string
                    idempotency_key: string
                    status?: 'queued' | 'running' | 'succeeded' | 'partial' | 'failed' | 'dead_letter' | 'cancelled'
                    attempts?: number
                    max_attempts?: number
                    next_run_at?: string
                    lease_owner?: string | null
                    lease_expires_at?: string | null
                    locked_at?: string | null
                    fencing_token?: number
                    payload?: Json
                    result_summary?: Json | null
                    error_message?: string | null
                    created_by?: string | null
                    created_at?: string
                    started_at?: string | null
                    finished_at?: string | null
                    updated_at?: string
                }
                Update: {
                    id?: string
                    provider?: string
                    job_type?: string
                    idempotency_key?: string
                    status?: 'queued' | 'running' | 'succeeded' | 'partial' | 'failed' | 'dead_letter' | 'cancelled'
                    attempts?: number
                    max_attempts?: number
                    next_run_at?: string
                    lease_owner?: string | null
                    lease_expires_at?: string | null
                    locked_at?: string | null
                    fencing_token?: number
                    payload?: Json
                    result_summary?: Json | null
                    error_message?: string | null
                    created_by?: string | null
                    created_at?: string
                    started_at?: string | null
                    finished_at?: string | null
                    updated_at?: string
                }
            }
            merchant_product_status: {
                Row: {
                    produto_id: number
                    account_id: string
                    google_offer_id: string
                    google_product_name: string | null
                    approval_status: 'approved' | 'disapproved' | 'pending' | 'limited' | 'unknown'
                    destination_statuses: Json
                    item_issues_count: number
                    fencing_token: number
                    last_synced_hash: string | null
                    last_google_sync_at: string | null
                    raw_status_summary: Json
                    created_at: string
                    updated_at: string
                }
                Insert: {
                    produto_id: number
                    account_id?: string
                    google_offer_id: string
                    google_product_name?: string | null
                    approval_status?: 'approved' | 'disapproved' | 'pending' | 'limited' | 'unknown'
                    destination_statuses?: Json
                    item_issues_count?: number
                    fencing_token?: number
                    last_synced_hash?: string | null
                    last_google_sync_at?: string | null
                    raw_status_summary?: Json
                    created_at?: string
                    updated_at?: string
                }
                Update: {
                    produto_id?: number
                    account_id?: string
                    google_offer_id?: string
                    google_product_name?: string | null
                    approval_status?: 'approved' | 'disapproved' | 'pending' | 'limited' | 'unknown'
                    destination_statuses?: Json
                    item_issues_count?: number
                    fencing_token?: number
                    last_synced_hash?: string | null
                    last_google_sync_at?: string | null
                    raw_status_summary?: Json
                    created_at?: string
                    updated_at?: string
                }
            }
            merchant_issues: {
                Row: {
                    id: string
                    produto_id: number | null
                    scope_key: string
                    account_id: string
                    reporting_context: string
                    issue_key: string
                    source: 'local_audit' | 'google_merchant_api' | 'search_console' | 'commerce_readiness'
                    code: string
                    severity: 'error' | 'warning' | 'info'
                    attribute: string | null
                    title: string
                    detail: string | null
                    resolution_hint: string | null
                    status: 'open' | 'resolved' | 'ignored'
                    fencing_token: number
                    ignored_at: string | null
                    ignored_by: string | null
                    ignore_reason: string | null
                    severity_changed_while_ignored: boolean
                    previous_severity: string | null
                    first_seen_at: string
                    last_seen_at: string
                    resolved_at: string | null
                    updated_at: string
                }
                Insert: {
                    id?: string
                    produto_id?: number | null
                    scope_key: string
                    account_id?: string
                    reporting_context?: string
                    issue_key: string
                    source: 'local_audit' | 'google_merchant_api' | 'search_console' | 'commerce_readiness'
                    code: string
                    severity: 'error' | 'warning' | 'info'
                    attribute?: string | null
                    title: string
                    detail?: string | null
                    resolution_hint?: string | null
                    status?: 'open' | 'resolved' | 'ignored'
                    fencing_token?: number
                    ignored_at?: string | null
                    ignored_by?: string | null
                    ignore_reason?: string | null
                    severity_changed_while_ignored?: boolean
                    previous_severity?: string | null
                    first_seen_at?: string
                    last_seen_at?: string
                    resolved_at?: string | null
                    updated_at?: string
                }
                Update: {
                    id?: string
                    produto_id?: number | null
                    scope_key?: string
                    account_id?: string
                    reporting_context?: string
                    issue_key?: string
                    source?: 'local_audit' | 'google_merchant_api' | 'search_console' | 'commerce_readiness'
                    code?: string
                    severity?: 'error' | 'warning' | 'info'
                    attribute?: string | null
                    title?: string
                    detail?: string | null
                    resolution_hint?: string | null
                    status?: 'open' | 'resolved' | 'ignored'
                    fencing_token?: number
                    ignored_at?: string | null
                    ignored_by?: string | null
                    ignore_reason?: string | null
                    severity_changed_while_ignored?: boolean
                    previous_severity?: string | null
                    first_seen_at?: string
                    last_seen_at?: string
                    resolved_at?: string | null
                    updated_at?: string
                }
            }
            audit_logs: {
                Row: {
                    id: string
                    actor: string
                    action: string
                    entity_type: string
                    entity_id: string | null
                    before_state: Json | null
                    after_state: Json | null
                    metadata: Json
                    created_at: string
                }
                Insert: {
                    id?: string
                    actor: string
                    action: string
                    entity_type: string
                    entity_id?: string | null
                    before_state?: Json | null
                    after_state?: Json | null
                    metadata?: Json
                    created_at?: string
                }
                Update: {
                    id?: string
                    actor?: string
                    action?: string
                    entity_type?: string
                    entity_id?: string | null
                    before_state?: Json | null
                    after_state?: Json | null
                    metadata?: Json
                    created_at?: string
                }
            }
        }
        Views: {
            [_ in never]: never
        }
        Functions: {
            reservar_numeros_rifa: {
                Args: {
                    id_rifa_param: number
                    numeros_escolhidos_param: number[]
                    nome_cliente_param: string
                    telefone_param: string
                }
                Returns: {
                    participante_id: number
                    status: string
                }[]
            }
            admin_draw_raffle_winner: {
                Args: {
                    p_rifa_id: number
                    p_premio_id: number
                }
                Returns: Record<string, unknown>
            }
            admin_set_raffle_winner_by_number: {
                Args: {
                    p_rifa_id: number
                    p_premio_id: number
                    p_numero: number
                }
                Returns: Record<string, unknown>
            }
            admin_update_participant_status: {
                Args: {
                    p_rifa_id: number
                    p_participante_id: number
                    p_status: string
                }
                Returns: void
            }
            admin_save_raffle_with_prizes: {
                Args: {
                    p_raffle: Record<string, unknown>
                    p_prizes: Record<string, unknown>[]
                }
                Returns: number
            }
            admin_delete_raffle: {
                Args: {
                    p_rifa_id: number
                }
                Returns: void
            }
            increment_daily_metrics: {
                Args: {
                    p_date: string
                    p_is_new_session: boolean
                    p_page_views: number
                    p_duration: number
                    p_device_type: string
                    p_has_conversion: boolean
                    p_pages: string[]
                }
                Returns: void
            }
            increment_coupon_usage: {
                Args: {
                    p_codigo: string
                }
                Returns: {
                    success: boolean
                    error?: string
                    count?: number
                }
            }
            claim_merchant_sync_job: {
                Args: {
                    p_provider: string
                    p_job_type: string
                    p_lease_owner: string
                    p_lease_seconds?: number
                }
                Returns: Record<string, unknown>[]
            }
            renew_merchant_sync_lease: {
                Args: {
                    p_job_id: string
                    p_lease_owner: string
                    p_fencing_token: number
                    p_lease_seconds?: number
                }
                Returns: boolean
            }
            commit_merchant_readonly_sync_result: {
                Args: {
                    p_job_id: string
                    p_lease_owner: string
                    p_fencing_token: number
                    p_account_id: string
                    p_statuses: Json
                    p_issues: Json
                    p_reconciliation_scopes: Json
                    p_result_summary: Json
                    p_final_status?: 'succeeded' | 'partial'
                }
                Returns: Record<string, unknown>
            }
            fail_merchant_sync_job: {
                Args: {
                    p_job_id: string
                    p_lease_owner: string
                    p_fencing_token: number
                    p_error_message: string
                    p_terminal?: boolean
                }
                Returns: Record<string, unknown>
            }
            admin_transition_merchant_issue_status: {
                Args: {
                    p_issue_id: string
                    p_target_status: 'open' | 'ignored' | 'resolved'
                    p_actor: string
                    p_reason?: string | null
                }
                Returns: Record<string, unknown>
            }
            cleanup_merchant_3_retention: {
                Args: {
                    p_jobs_days?: number
                    p_audit_days?: number
                }
                Returns: Record<string, unknown>
            }
        }
        Enums: {
            [_ in never]: never
        }
    }
}