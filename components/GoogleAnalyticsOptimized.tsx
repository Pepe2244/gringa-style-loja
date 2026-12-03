'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { flushPendingEvents, trackEvent } from '@/utils/analytics';
import { clearAnalyticsAttribution, hasAnalyticsConsent, refreshAnalyticsAttribution } from '@/utils/analytics-attribution';

interface Props {
    gaId: string;
    merchantFunnelEnabled: boolean;
}

declare global {
    interface Window {
        dataLayer?: unknown[];
        gtag?: (...args: unknown[]) => void;
        _gtmLoaded?: boolean;
        merchantFunnelEnabled?: boolean;
    }
}

export default function GoogleAnalyticsOptimized({ gaId, merchantFunnelEnabled }: Props) {
    const pathname = usePathname();
    const lastPage = useRef<string | null>(null);

    useEffect(() => {
        window.merchantFunnelEnabled = merchantFunnelEnabled;
        const disableKey = 'ga-disable-' + gaId;
        const setDisabled = (disabled: boolean) => Object.assign(window, { [disableKey]: disabled });

        const record = () => {
            if (!/^G-[A-Z0-9]{4,20}$/.test(gaId) || !hasAnalyticsConsent() || !pathname
                || pathname === '/admin' || pathname.startsWith('/admin/')) {
                setDisabled(true);
                return;
            }
            setDisabled(false);

            const location = new URL(pathname, window.location.origin).href;
            if (!window._gtmLoaded) {
                window._gtmLoaded = true;
                window.dataLayer ??= [];
                window.gtag ??= function () {
                    // The Google tag reference uses the arguments object for this data-layer command.
                    // eslint-disable-next-line prefer-rest-params
                    window.dataLayer?.push(arguments);
                };
                window.gtag('js', new Date());
                window.gtag('consent', 'default', {
                    analytics_storage: 'granted',
                    ad_storage: 'denied',
                    ad_user_data: 'denied',
                    ad_personalization: 'denied',
                });
                window.gtag('config', gaId, {
                    send_page_view: false,
                    page_location: location,
                    page_referrer: '',
                    allow_google_signals: false,
                    allow_ad_personalization_signals: false,
                });
                const script = document.createElement('script');
                script.src = 'https://www.googletagmanager.com/gtag/js?id=' + gaId;
                script.async = true;
                document.head.appendChild(script);
            }
            window.gtag?.('consent', 'update', { analytics_storage: 'granted' });
            if (lastPage.current !== pathname) {
                lastPage.current = pathname;
                window.gtag?.('set', { page_location: location, page_referrer: '' });
                trackEvent('page_view', { page_location: location, page_referrer: '' });
            }
            if (merchantFunnelEnabled) refreshAnalyticsAttribution(gaId);
            flushPendingEvents();
        };
        const revoke = () => {
            setDisabled(true);
            lastPage.current = null;
            clearAnalyticsAttribution();
            flushPendingEvents();
            window.gtag?.('consent', 'update', { analytics_storage: 'denied' });
        };

        record();
        window.addEventListener('cookieConsentGranted', record);
        window.addEventListener('cookieConsentDenied', revoke);
        return () => {
            window.removeEventListener('cookieConsentGranted', record);
            window.removeEventListener('cookieConsentDenied', revoke);
        };
    }, [gaId, pathname, merchantFunnelEnabled]);

    return null;
}
