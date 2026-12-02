'use server';

import { headers } from 'next/headers';
import {
    clearAdminSession,
    createAdminSession,
    isAdminAuthenticated,
    isValidAdminPassword,
} from '@/lib/admin-auth';
import {
    checkAdminLoginRateLimit,
    clearLocalAdminLoginAttempts,
    extractClientIP,
} from '@/lib/admin-rate-limit';

export async function loginAction(formData: FormData) {
    const headerList = await headers();
    const ip = extractClientIP((name) => headerList.get(name));

    const rateLimit = await checkAdminLoginRateLimit(ip);
    if (!rateLimit.allowed) {
        return {
            success: false,
            message: `Muitas tentativas. Bloqueio temporário ativo por mais ${rateLimit.retryAfterSeconds} segundos.`,
        };
    }

    if (!process.env.ADMIN_PASSWORD?.trim()) {
        console.error('ERRO CRÍTICO DE SEGURANÇA: A variável ADMIN_PASSWORD não está configurada no painel do servidor.');
        return { success: false, message: 'Erro de configuração no servidor. Contate o suporte.' };
    }

    const rawPassword = formData.get('password');
    const password = typeof rawPassword === 'string' ? rawPassword : '';

    if (isValidAdminPassword(password)) {
        clearLocalAdminLoginAttempts(ip);
        await createAdminSession();
        return { success: true };
    }

    await new Promise((res) => setTimeout(res, 800));
    return { success: false, message: 'Senha incorreta' };
}

export async function logoutAction() {
    await clearAdminSession();
}

export async function checkAuth() {
    return isAdminAuthenticated();
}
