import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export interface StoredPasswordRecord {
  salt: string;
  hash: string;
  updatedAt: string;
}

export interface AdminTokenPayload {
  role: 'admin';
  iat: number;
  exp: number;
}

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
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

export function getEnvAdminPassword(): string | null {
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

export function getFirebaseAdminEmailHint(): string {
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

export function getStoredPasswordRecord(): StoredPasswordRecord | null {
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

export function saveStoredPasswordRecord(password: string): StoredPasswordRecord {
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

export function getAuthStatus(): {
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

export function verifyAdminPassword(candidate: string): boolean {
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

export function issueAdminToken(): { token: string; expiresAt: number } {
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

export function verifyAdminToken(authHeader?: string | null): AdminTokenPayload | null {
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

export function checkRateLimit(clientKey: string): { allowed: boolean; retryAfterSec?: number } {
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

export function recordFailedAttempt(clientKey: string): void {
  const now = Date.now();
  const entry = loginAttempts.get(clientKey);
  if (!entry || entry.resetAt <= now) {
    loginAttempts.set(clientKey, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return;
  }
  entry.count += 1;
}

export function clearFailedAttempts(clientKey: string): void {
  loginAttempts.delete(clientKey);
}
