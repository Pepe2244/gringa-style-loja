/**
 * ANALYTICS TRACKING UTILITY
 * Centraliza todos os eventos de tracking para Google Analytics
 */

import { hasAnalyticsConsent } from './analytics-attribution.ts';

const pendingEvents: Array<{ eventName: string; params: Record<string, unknown> }> = [];

export const trackEvent = (eventName: string, params: Record<string, unknown> = {}) => {
    if (typeof window === 'undefined' || !hasAnalyticsConsent() || eventName === 'purchase'
        || window.location?.pathname.startsWith('/admin')) return;
    if (window.gtag) window.gtag('event', eventName, params);
    else if (pendingEvents.length < 50) pendingEvents.push({ eventName, params });
};

export const flushPendingEvents = () => {
    if (!hasAnalyticsConsent()) pendingEvents.length = 0;
    if (typeof window === 'undefined' || !window.gtag) return;
    for (const event of pendingEvents.splice(0)) {
        trackEvent(event.eventName, event.params);
    }
};

export const trackButtonClick = (buttonId: string, buttonName: string, context?: string) => {
    trackEvent('button_click', {
        button_id: buttonId,
        button_name: buttonName,
        context: context || 'unknown',
        timestamp: new Date().toISOString()
    });
};

export const trackFormInteraction = (formName: string, fieldName: string, action: 'focus' | 'blur' | 'change') => {
    trackEvent('form_interaction', {
        form_name: formName,
        field_name: fieldName,
        action: action,
        timestamp: new Date().toISOString()
    });
};

export const trackFormSubmit = (formName: string, fieldsCount: number) => {
    trackEvent('form_submit', {
        form_name: formName,
        fields_count: fieldsCount,
        timestamp: new Date().toISOString()
    });
};

export const trackFormAbandon = (formName: string, completionPercentage: number) => {
    trackEvent('form_abandon', {
        form_name: formName,
        completion_percentage: completionPercentage,
        timestamp: new Date().toISOString()
    });
};

export const trackScrollDepth = (pageSection: string, depth: number) => {
    trackEvent('scroll_depth', {
        page_section: pageSection,
        depth_percentage: depth,
        timestamp: new Date().toISOString()
    });
};

export const trackSearchQuery = (query: string, resultsCount: number) => {
    trackEvent('search_query', {
        query_length: query.length,
        results_count: resultsCount,
        timestamp: new Date().toISOString()
    });
};

export const trackFilterUsage = (filterType: string, filterValue: string) => {
    trackEvent('filter_applied', {
        filter_type: filterType,
        filter_value: filterValue,
        timestamp: new Date().toISOString()
    });
};

export const trackVariantSelection = (productId: number, productName: string, variantType: string, variantValue: string) => {
    trackEvent('variant_selected', {
        product_id: productId,
        product_name: productName,
        variant_type: variantType,
        variant_value: variantValue,
        timestamp: new Date().toISOString()
    });
};

export const trackCouponApplication = (_couponCode: string, discountAmount: number, success: boolean) => {
    trackEvent('coupon_applied', {
        discount_amount: discountAmount,
        success: success,
        timestamp: new Date().toISOString()
    });
};

export const trackNewsletterSignup = (success: boolean, _email?: string) => {
    trackEvent('newsletter_signup', {
        success: success,
        timestamp: new Date().toISOString()
    });
};

export const trackError = (_errorMessage: string, _errorContext?: string | Record<string, unknown>) => {
    trackEvent('error_occurred', {
        timestamp: new Date().toISOString(),
    });
};

export const trackWishlistAction = (action: 'add' | 'remove', productId: number, productName: string) => {
    trackEvent('wishlist_action', {
        action: action,
        product_id: productId,
        product_name: productName,
        timestamp: new Date().toISOString()
    });
};

export const trackRecentlyViewed = (productId: number, productName: string) => {
    trackEvent('product_view_recorded', {
        product_id: productId,
        product_name: productName,
        timestamp: new Date().toISOString()
    });
};

export const trackImageZoom = (productId: number, imageIndex: number) => {
    trackEvent('image_zoomed', {
        product_id: productId,
        image_index: imageIndex,
        timestamp: new Date().toISOString()
    });
};

export const trackProductShare = (productId: number, productName: string, platform: string) => {
    trackEvent('product_shared', {
        product_id: productId,
        product_name: productName,
        platform: platform,
        timestamp: new Date().toISOString()
    });
};

export const trackBreadcrumbClick = (breadcrumbPath: string, level: number) => {
    trackEvent('breadcrumb_clicked', {
        breadcrumb_path: breadcrumbPath,
        level: level,
        timestamp: new Date().toISOString()
    });
};

export const trackCheckoutStart = (source: string, itemCount: number) => {
    trackEvent('checkout_started', {
        source,
        item_count: itemCount,
        timestamp: new Date().toISOString()
    });
};

    export const trackPurchaseIntent = (productId: number, productName: string, intent: 'quick_view' | 'buy_now' | 'wishlist' | 'favorite' | 'view_item') => {
        trackEvent('purchase_intent', {
            product_id: productId,
            product_name: productName,
            intent,
            timestamp: new Date().toISOString()
        });
    };

export interface EcommerceAnalyticsItem {
    item_id: string | number;
    item_name: string;
    item_category?: string;
    price?: number;
    quantity?: number;
    item_variant?: string;
    variant?: string;
}

export const trackSelectItem = (
    productId: number | string,
    productName: string,
    price?: number,
    category?: string
) => {
    if (!hasAnalyticsConsent() || typeof window === 'undefined') return;
    const item: EcommerceAnalyticsItem = {
        item_id: String(productId),
        item_name: productName,
        ...(category ? { item_category: category } : {}),
        ...(typeof price === 'number' && Number.isFinite(price) ? { price } : {}),
    };

    if (typeof window !== 'undefined' && typeof (window as any).trackAnalyticsEvent === 'function') {
        (window as any).trackAnalyticsEvent({
            event: 'select_item',
            category: 'ecommerce',
            action: 'select_item',
            label: String(productId),
            value: typeof price === 'number' && Number.isFinite(price) ? price : undefined,
            customParameters: {
                currency: 'BRL',
                items: [item],
            },
        });
        return;
    }

    trackEvent('select_item', {
        currency: 'BRL',
        items: [item],
    });
};

export const trackBeginCheckout = (params: {
    value: number;
    items: EcommerceAnalyticsItem[];
    label?: string;
}) => {
    if (!hasAnalyticsConsent() || typeof window === 'undefined') return;
    if (typeof window !== 'undefined' && typeof (window as any).trackAnalyticsEvent === 'function') {
        (window as any).trackAnalyticsEvent({
            event: 'begin_checkout',
            category: 'ecommerce',
            action: 'begin_checkout',
            label: params.label || 'checkout',
            value: params.value,
            customParameters: {
                currency: 'BRL',
                items: params.items,
            },
        });
        return;
    }

    trackEvent('begin_checkout', {
        currency: 'BRL',
        value: params.value,
        items: params.items,
    });
};

export function trackMerchantFunnelEvent(
    event: 'generate_lead' | 'whatsapp_click' | 'shipping_quote' | 'remove_from_cart',
    source: 'checkout_carrinho' | 'compra_rapida' | 'produto',
    items?: EcommerceAnalyticsItem[],
): void {
    if (typeof window === 'undefined' || !window.merchantFunnelEnabled) return;
    trackEvent(event, { source, ...(items?.length ? { items } : {}) });
}
