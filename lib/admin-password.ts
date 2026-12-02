import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AdminEnv } from './admin-session-core.ts';

export function isValidAdminPassword(
  password: unknown,
  env: AdminEnv = typeof process !== 'undefined' ? process.env : {}
): password is string {
  const expected = env.ADMIN_PASSWORD?.trim();
  if (typeof password !== 'string' || !expected || password.length > 1024) return false;

  const submitted = password.trim();
  if (!submitted) return false;

  const submittedHash = createHmac('sha256', 'admin-password-check').update(submitted).digest();
  const expectedHash = createHmac('sha256', 'admin-password-check').update(expected).digest();
  return timingSafeEqual(submittedHash, expectedHash);
}
