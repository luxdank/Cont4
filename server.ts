import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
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
} from './server/adminAuth.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || req.socket.remoteAddress || 'unknown';
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.set('trust proxy', 1);
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/admin/status', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getAuthStatus());
  });

  app.post('/api/admin/setup', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const status = getAuthStatus();
    if (status.configured) {
      res.status(409).json({
        error: 'A senha do painel já foi configurada. Faça login com a senha atual.',
      });
      return;
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (password.length < 6 || password.length > 128) {
      res.status(400).json({
        error: 'A senha deve ter entre 6 e 128 caracteres.',
      });
      return;
    }

    saveStoredPasswordRecord(password);
    const { token, expiresAt } = issueAdminToken();
    res.status(201).json({
      token,
      expiresAt,
      source: 'claimed',
      firebaseEmail: getFirebaseAdminEmailHint(),
    });
  });

  app.post('/api/admin/login', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const clientIp = getClientIp(req);
    const limitCheck = checkRateLimit(clientIp);
    if (!limitCheck.allowed) {
      res.status(429).json({
        error: `Muitas tentativas incorretas. Aguarde ${limitCheck.retryAfterSec}s e tente novamente.`,
      });
      return;
    }

    const status = getAuthStatus();
    if (!status.configured) {
      res.status(428).json({
        error: 'Nenhuma senha configurada ainda. Defina a senha inicial do painel.',
        needsSetup: true,
      });
      return;
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!verifyAdminPassword(password)) {
      recordFailedAttempt(clientIp);
      res.status(401).json({
        error:
          status.source === 'env'
            ? 'Senha incorreta. Confira se o valor salvo na variável ADMIN_PASSWORD (Secrets ou Vercel) está igual à senha digitada.'
            : 'Senha incorreta. Tente novamente.',
      });
      return;
    }

    clearFailedAttempts(clientIp);
    const { token, expiresAt } = issueAdminToken();
    res.json({
      token,
      expiresAt,
      source: status.source,
      firebaseEmail: getFirebaseAdminEmailHint(),
    });
  });

  app.get('/api/admin/session', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const payload = verifyAdminToken(req.headers.authorization);
    if (!payload) {
      res.status(401).json({ authenticated: false });
      return;
    }
    res.json({
      authenticated: true,
      expiresAt: payload.exp,
      source: getAuthStatus().source,
    });
  });

  app.post('/api/admin/change-password', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const payload = verifyAdminToken(req.headers.authorization);
    if (!payload) {
      res.status(401).json({ error: 'Sessão expirada. Entre novamente.' });
      return;
    }

    if (getEnvAdminPassword() !== null) {
      res.status(400).json({
        error:
          'A senha está definida pela variável de ambiente ADMIN_PASSWORD. Altere-a nas configurações do servidor/Vercel.',
      });
      return;
    }

    const currentPassword =
      typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
    const newPassword =
      typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

    if (!verifyAdminPassword(currentPassword)) {
      res.status(401).json({ error: 'A senha atual está incorreta.' });
      return;
    }

    if (newPassword.length < 6 || newPassword.length > 128) {
      res.status(400).json({ error: 'A nova senha deve ter entre 6 e 128 caracteres.' });
      return;
    }

    saveStoredPasswordRecord(newPassword);
    const { token, expiresAt } = issueAdminToken();
    res.json({ ok: true, token, expiresAt });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
