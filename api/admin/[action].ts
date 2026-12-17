import type { IncomingMessage, ServerResponse } from 'http';
import {
  getAuthStatus,
  verifyAdminPassword,
  saveStoredPasswordRecord,
  issueAdminToken,
  verifyAdminToken,
  getFirebaseAdminEmailHint,
  getEnvAdminPassword,
  checkRateLimit,
  recordFailedAttempt,
  clearFailedAttempts,
} from '../../server/adminAuth.ts';

interface VercelLikeRequest extends IncomingMessage {
  body?: Record<string, unknown> | string;
  query?: Record<string, string | string[]>;
}

interface VercelLikeResponse extends ServerResponse {
  status?: (code: number) => VercelLikeResponse;
  json?: (data: unknown) => void;
}

function sendJson(res: VercelLikeResponse, statusCode: number, data: unknown): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.statusCode = statusCode;
  res.end(JSON.stringify(data));
}

async function parseJsonBody(req: VercelLikeRequest): Promise<Record<string, unknown>> {
  if (req.body && typeof req.body === 'object') {
    return req.body;
  }
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    if (chunks.reduce((sum, b) => sum + b.length, 0) > 65536) {
      break;
    }
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function getActionName(req: VercelLikeRequest): string {
  const queryAction = req.query?.action;
  if (typeof queryAction === 'string' && queryAction) return queryAction;
  if (Array.isArray(queryAction) && queryAction[0]) return queryAction[0];
  const urlPath = (req.url || '').split('?')[0];
  const match = urlPath.match(/\/api\/admin\/([^/?#]+)/);
  return match?.[1] || '';
}

function getClientIp(req: VercelLikeRequest): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

export default async function handler(req: VercelLikeRequest, res: VercelLikeResponse) {
  const action = getActionName(req);
  const method = (req.method || 'GET').toUpperCase();

  if (action === 'status' && method === 'GET') {
    return sendJson(res, 200, getAuthStatus());
  }

  if (action === 'session' && method === 'GET') {
    const authHeader =
      typeof req.headers.authorization === 'string' ? req.headers.authorization : null;
    const payload = verifyAdminToken(authHeader);
    if (!payload) {
      return sendJson(res, 401, { authenticated: false });
    }
    return sendJson(res, 200, {
      authenticated: true,
      expiresAt: payload.exp,
      source: getAuthStatus().source,
    });
  }

  if (action === 'setup' && method === 'POST') {
    const status = getAuthStatus();
    if (status.configured) {
      return sendJson(res, 409, {
        error: 'A senha do painel já foi configurada. Faça login com a senha atual.',
      });
    }
    const body = await parseJsonBody(req);
    const password = typeof body.password === 'string' ? body.password : '';
    if (password.length < 6 || password.length > 128) {
      return sendJson(res, 400, {
        error: 'A senha deve ter entre 6 e 128 caracteres.',
      });
    }
    saveStoredPasswordRecord(password);
    const { token, expiresAt } = issueAdminToken();
    return sendJson(res, 201, {
      token,
      expiresAt,
      source: 'claimed',
      firebaseEmail: getFirebaseAdminEmailHint(),
    });
  }

  if (action === 'login' && method === 'POST') {
    const clientIp = getClientIp(req);
    const limitCheck = checkRateLimit(clientIp);
    if (!limitCheck.allowed) {
      return sendJson(res, 429, {
        error: `Muitas tentativas incorretas. Aguarde ${limitCheck.retryAfterSec}s e tente novamente.`,
      });
    }

    const status = getAuthStatus();
    if (!status.configured) {
      return sendJson(res, 428, {
        error: 'Nenhuma senha configurada ainda. Defina a senha inicial do painel.',
        needsSetup: true,
      });
    }

    const body = await parseJsonBody(req);
    const password = typeof body.password === 'string' ? body.password : '';
    if (!verifyAdminPassword(password)) {
      recordFailedAttempt(clientIp);
      return sendJson(res, 401, {
        error:
          status.source === 'env'
            ? 'Senha incorreta. Confira se o valor salvo na variável ADMIN_PASSWORD (Secrets ou Vercel) está igual à senha digitada.'
            : 'Senha incorreta. Tente novamente.',
      });
    }

    clearFailedAttempts(clientIp);
    const { token, expiresAt } = issueAdminToken();
    return sendJson(res, 200, {
      token,
      expiresAt,
      source: status.source,
      firebaseEmail: getFirebaseAdminEmailHint(),
    });
  }

  if (action === 'change-password' && method === 'POST') {
    const authHeader =
      typeof req.headers.authorization === 'string' ? req.headers.authorization : null;
    const payload = verifyAdminToken(authHeader);
    if (!payload) {
      return sendJson(res, 401, { error: 'Sessão expirada. Entre novamente.' });
    }

    if (getEnvAdminPassword() !== null) {
      return sendJson(res, 400, {
        error:
          'A senha está definida pela variável de ambiente ADMIN_PASSWORD. Altere-a nas configurações da Vercel.',
      });
    }

    const body = await parseJsonBody(req);
    const currentPassword =
      typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

    if (!verifyAdminPassword(currentPassword)) {
      return sendJson(res, 401, { error: 'A senha atual está incorreta.' });
    }
    if (newPassword.length < 6 || newPassword.length > 128) {
      return sendJson(res, 400, {
        error: 'A nova senha deve ter entre 6 e 128 caracteres.',
      });
    }

    saveStoredPasswordRecord(newPassword);
    const { token, expiresAt } = issueAdminToken();
    return sendJson(res, 200, { ok: true, token, expiresAt });
  }

  return sendJson(res, 404, { error: 'Rota não encontrada.' });
}
