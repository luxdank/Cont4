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
    throw new Error(`Servidor de autenticação indisponível (HTTP ${res.status}).`);
  }
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    throw new Error('O endpoint /api/admin/status não retornou JSON válido.');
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
    throw new Error(
      data.error || `Não foi possível configurar a senha (HTTP ${res.status}).`
    );
  }
  return data as AdminLoginResponse;
}

export async function loginAdminWithPassword(password: string): Promise<
  | {
      ok: true;
      data: AdminLoginResponse;
    }
  | {
      ok: false;
      needsSetup?: boolean;
      error: string;
    }
> {
  const res = await fetch('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  const contentType = res.headers.get('content-type') || '';
  const data = (
    contentType.includes('application/json') ? await res.json().catch(() => ({})) : {}
  ) as Partial<AdminLoginResponse> & {
    error?: string;
    needsSetup?: boolean;
  };

  if (!res.ok || !data.token) {
    if (res.status !== 401 && res.status !== 428 && res.status !== 429 && !data.error) {
      return {
        ok: false,
        error: `Erro no servidor de login (HTTP ${res.status}). Verifique o deploy das rotas /api.`,
      };
    }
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

export async function verifyAdminSession(
  token: string
): Promise<'valid' | 'invalid' | 'error'> {
  try {
    const res = await fetch('/api/admin/session', {
      method: 'GET',
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    if (res.status === 401) return 'invalid';
    if (!res.ok) return 'error';
    const data = (await res.json().catch(() => ({}))) as { authenticated?: boolean };
    return data.authenticated ? 'valid' : 'invalid';
  } catch {
    return 'error';
  }
}
