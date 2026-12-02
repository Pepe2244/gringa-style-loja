import { NextResponse } from 'next/server';
import { createAdminSession, isValidAdminPassword } from '@/lib/admin-auth';
import {
  checkAdminLoginRateLimit,
  clearLocalAdminLoginAttempts,
  extractClientIP,
} from '@/lib/admin-rate-limit';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

export async function POST(request: Request) {
  try {
    const ip = extractClientIP((name) => request.headers.get(name));
    const rateLimit = await checkAdminLoginRateLimit(ip);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          success: false,
          message: `Muitas tentativas. Tente novamente em ${rateLimit.retryAfterSeconds} segundos.`,
        },
        {
          status: 429,
          headers: {
            ...NO_STORE_HEADERS,
            'Retry-After': String(rateLimit.retryAfterSeconds),
          },
        }
      );
    }

    const body = await request.json().catch(() => null);

    if (
      !body ||
      typeof body !== 'object' ||
      !('password' in body) ||
      typeof body.password !== 'string'
    ) {
      return NextResponse.json(
        { success: false, message: 'Dados inválidos.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (!process.env.ADMIN_PASSWORD?.trim()) {
      return NextResponse.json(
        { success: false, message: 'Erro de configuração no servidor.' },
        { status: 500, headers: NO_STORE_HEADERS }
      );
    }

    if (isValidAdminPassword(body.password)) {
      clearLocalAdminLoginAttempts(ip);
      await createAdminSession();
      return NextResponse.json({ success: true }, { headers: NO_STORE_HEADERS });
    }

    await new Promise((res) => setTimeout(res, 800));
    return NextResponse.json(
      { success: false, message: 'Senha incorreta' },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    console.error('Admin login route error:', error);
    return NextResponse.json(
      { success: false, message: 'Erro interno do servidor' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
