export interface AdminAuthStatus {
  configured: boolean;
  source: 'env' | 'claimed' | 'unset';
  hasFirebaseEmailHint: boolean;
}

export interface AdminLoginResponse {
  token: string;
  expiresAt: number;
  source: 'env' | 'claimed';
  firebaseEmail?: string | null;
}

export async function fetchAdminAuthStatus(): Promise<AdminAuthStatus> {
  const res = await fetch('/api/admin/status', {
    method: 'GET',
    cache: 'no-store',
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as AdminAuthStatus;
}

export async function setupAdminPassword(password: string): Promise<AdminLoginResponse> {
  const res = await fetch('/api/admin/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  const data = (await res.json().catch(() => ({}))) as Partial<AdminLoginResponse> & {
    error?: string;
  };
  if (!res.ok || !data.token) {
    throw new Error(data.error || 'Não foi possível definir a senha do painel.');
  }
  return data as AdminLoginResponse;
}

export async function loginAdminWithPassword(password: string): Promise<{
  ok: true;
  data: AdminLoginResponse;
} | {
  ok: false;
  needsSetup?: boolean;
  error: string;
}> {
  const res = await fetch('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  const data = (await res.json().catch(() => ({}))) as Partial<AdminLoginResponse> & {
    error?: string;
    needsSetup?: boolean;
  };
  if (!res.ok || !data.token) {
    return {
      ok: false,
      needsSetup: Boolean(data.needsSetup),
      error: data.error || 'Senha incorreta. Tente novamente.',
    };
  }
  return {
    ok: true,
    data: data as AdminLoginResponse,
  };
}

export async function verifyAdminSession(token: string): Promise<boolean> {
  try {
    const res = await fetch('/api/admin/session', {
      method: 'GET',
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { authenticated?: boolean };
    return Boolean(data.authenticated);
  } catch {
    return false;
  }
}

export async function changeAdminPassword(
  token: string,
  currentPassword: string,
  newPassword: string
): Promise<{ token: string; expiresAt: number }> {
  const res = await fetch('/api/admin/change-password', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ currentPassword, newPassword }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    token?: string;
    expiresAt?: number;
    error?: string;
  };
  if (!res.ok || !data.token) {
    throw new Error(data.error || 'Não foi possível alterar a senha.');
  }
  return {
    token: data.token,
    expiresAt: data.expiresAt || Date.now() + 12 * 60 * 60 * 1000,
  };
}
