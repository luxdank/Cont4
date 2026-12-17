import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { IncomingMessage, ServerResponse } from 'http';

interface StoredPasswordRecord {
  salt: string;
  hash: string;
  updatedAt: string;
}

interface AdminTokenPayload {
  role: 'admin';
  iat: number;
  exp: number;
}

interface VercelLikeRequest extends IncomingMessage {
  body?: Record<string, unknown> | string;
  query?: Record<string, string | string[]>;
}

interface VercelLikeResponse extends ServerResponse {
  status?: (code: number) => VercelLikeResponse;
  json?: (data: unknown) => void;
}

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_ATTEMPTS = 12;

const LOCAL_STORE_PATH = path.resolve(process.cwd(), '.admin-pass.json');
const TMP_STORE_PATH = path.join('/tmp', 'smartlink-admin-pass.json');

let memoryPasswordRecord: StoredPasswordRecord | null = null;
let memorySessionSecret: string | null = null;
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function readJsonFileSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeFileSafe(filePath: string, content: string): boolean {
  try {
    fs.writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

function getEnvAdminPassword(): string | null {
  const raw = process.env.ADMIN_PASSWORD;
  if (typeof raw !== 'string') return null;
  let cleaned = raw.trim();
  if (cleaned.startsWith('ADMIN_PASSWORD=')) {
    cleaned = cleaned.slice('ADMIN_PASSWORD='.length).trim();
  }
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned || cleaned === 'MY_ADMIN_PASSWORD') {
    return null;
  }
  return cleaned;
}

function getFirebaseAdminEmailHint(): string {
  const raw = process.env.FIREBASE_ADMIN_EMAIL;
  if (typeof raw === 'string') {
    let email = raw.trim();
    if (email.startsWith('FIREBASE_ADMIN_EMAIL=')) {
      email = email.slice('FIREBASE_ADMIN_EMAIL='.length).trim();
    }
    if (
      (email.startsWith('"') && email.endsWith('"')) ||
      (email.startsWith("'") && email.endsWith("'"))
    ) {
      email = email.slice(1, -1).trim();
    }
    if (email.includes('@')) {
      return email;
    }
  }
  return 'lhgsdos@gmail.com';
}

function getStoredPasswordRecord(): StoredPasswordRecord | null {
  if (memoryPasswordRecord) return memoryPasswordRecord;
  const local = readJsonFileSafe<StoredPasswordRecord>(LOCAL_STORE_PATH);
  if (local?.salt && local?.hash) {
    memoryPasswordRecord = local;
    return local;
  }
  const tmp = readJsonFileSafe<StoredPasswordRecord>(TMP_STORE_PATH);
  if (tmp?.salt && tmp?.hash) {
    memoryPasswordRecord = tmp;
    return tmp;
  }
  return null;
}

function saveStoredPasswordRecord(password: string): StoredPasswordRecord {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  const record: StoredPasswordRecord = {
    salt,
    hash,
    updatedAt: new Date().toISOString(),
  };
  memoryPasswordRecord = record;
  const serialized = JSON.stringify(record);
  if (!writeFileSafe(LOCAL_STORE_PATH, serialized)) {
    writeFileSafe(TMP_STORE_PATH, serialized);
  }
  return record;
}

function getSessionSecret(): string {
  const envSecret = process.env.SESSION_SECRET;
  if (typeof envSecret === 'string' && envSecret.trim().length >= 16) {
    return envSecret.trim();
  }
  const envPwd = getEnvAdminPassword();
  if (envPwd !== null) {
    return crypto
      .createHmac('sha256', 'smartlink-admin-session-v1')
      .update(envPwd, 'utf8')
      .digest('hex');
  }
  const stored = getStoredPasswordRecord();
  if (stored?.hash) {
    return crypto
      .createHmac('sha256', 'smartlink-admin-session-v1')
      .update(`${stored.salt}:${stored.hash}`, 'utf8')
      .digest('hex');
  }
  if (!memorySessionSecret) {
    memorySessionSecret = crypto.randomBytes(32).toString('hex');
  }
  return memorySessionSecret;
}

function getAuthStatus(): {
  configured: boolean;
  source: 'env' | 'claimed' | 'unset';
  hasFirebaseEmailHint: boolean;
} {
  const envPwd = getEnvAdminPassword();
  if (envPwd) {
    return {
      configured: true,
      source: 'env',
      hasFirebaseEmailHint: Boolean(getFirebaseAdminEmailHint()),
    };
  }
  const claimed = getStoredPasswordRecord();
  if (claimed) {
    return {
      configured: true,
      source: 'claimed',
      hasFirebaseEmailHint: Boolean(getFirebaseAdminEmailHint()),
    };
  }
  return {
    configured: false,
    source: 'unset',
    hasFirebaseEmailHint: Boolean(getFirebaseAdminEmailHint()),
  };
}

function constantTimeEqualsString(input: string, expected: string): boolean {
  const inputDigest = crypto.createHash('sha256').update(input, 'utf8').digest();
  const expectedDigest = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(inputDigest, expectedDigest);
}

function verifyAdminPassword(candidate: string): boolean {
  if (typeof candidate !== 'string' || candidate.length === 0 || candidate.length > 256) {
    return false;
  }
  const trimmedCandidate = candidate.trim();
  if (!trimmedCandidate) return false;

  const envPwd = getEnvAdminPassword();
  if (envPwd !== null) {
    return (
      constantTimeEqualsString(candidate, envPwd) ||
      constantTimeEqualsString(trimmedCandidate, envPwd)
    );
  }

  const stored = getStoredPasswordRecord();
  if (!stored) return false;

  try {
    const storedHashBuf = Buffer.from(stored.hash, 'hex');
    const candidateDerived = crypto.scryptSync(candidate, stored.salt, 64);
    if (
      candidateDerived.length === storedHashBuf.length &&
      crypto.timingSafeEqual(candidateDerived, storedHashBuf)
    ) {
      return true;
    }
    if (trimmedCandidate !== candidate) {
      const trimmedDerived = crypto.scryptSync(trimmedCandidate, stored.salt, 64);
      if (
        trimmedDerived.length === storedHashBuf.length &&
        crypto.timingSafeEqual(trimmedDerived, storedHashBuf)
      ) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

function issueAdminToken(): { token: string; expiresAt: number } {
  const now = Date.now();
  const expiresAt = now + TOKEN_TTL_MS;
  const payload: AdminTokenPayload = {
    role: 'admin',
    iat: now,
    exp: expiresAt,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encodedPayload)
    .digest('base64url');
  return {
    token: `${encodedPayload}.${signature}`,
    expiresAt,
  };
}

function verifyAdminToken(authHeader?: string | null): AdminTokenPayload | null {
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx >= token.length - 1) return null;

  const encodedPayload = token.slice(0, dotIdx);
  const providedSig = token.slice(dotIdx + 1);

  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encodedPayload)
    .digest('base64url');

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) return null;

  try {
    const decoded = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8')
    ) as AdminTokenPayload;
    if (decoded?.role !== 'admin' || typeof decoded.exp !== 'number') return null;
    if (decoded.exp <= Date.now()) return null;
    return decoded;
  } catch {
    return null;
  }
}

function checkRateLimit(clientKey: string): { allowed: boolean; retryAfterSec?: number } {
  const now = Date.now();
  const entry = loginAttempts.get(clientKey);
  if (!entry || entry.resetAt <= now) {
    return { allowed: true };
  }
  if (entry.count >= RATE_LIMIT_MAX_ATTEMPTS) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
  return { allowed: true };
}

function recordFailedAttempt(clientKey: string): void {
  const now = Date.now();
  const entry = loginAttempts.get(clientKey);
  if (!entry || entry.resetAt <= now) {
    loginAttempts.set(clientKey, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return;
  }
  entry.count += 1;
}

function clearFailedAttempts(clientKey: string): void {
  loginAttempts.delete(clientKey);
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
