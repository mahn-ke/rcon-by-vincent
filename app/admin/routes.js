// The admin page at /admin: secret keys and the audit log. Everything but the
// static assets requires an admin session (auth.js).
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const MAX_NAME_LENGTH = 60;

export function createAdminRouter({ auth, store }) {
  const router = express.Router();

  router.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
    });
    next();
  });
  router.use('/assets', express.static(path.join(PUBLIC_DIR, 'assets')));
  router.get('/login', auth.login);
  router.get('/callback', auth.callback);

  router.use(auth.requireAdmin);
  router.use(auth.requireSameOriginJson);
  router.use(express.json({ limit: '4kb' }));
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.get('/', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html'), { cacheControl: false }));
  router.post('/logout', auth.logout);

  router.get('/api/state', (req, res) => {
    res.json({ user: req.admin.name, keys: store.listKeys(), audit: store.listAudit() });
  });

  router.post('/api/keys', (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().replace(/\s+/g, ' ') : '';
    if (!name || name.length > MAX_NAME_LENGTH) return res.status(400).json({ error: `Enter a name of up to ${MAX_NAME_LENGTH} characters.` });
    if (store.hasKeyNamed(name)) return res.status(409).json({ error: 'There is already a key with this name.' });
    return res.status(201).json(store.addKey(name, req.admin.name));
  });

  router.delete('/api/keys/:id', (req, res) => {
    if (!store.removeKey(Number(req.params.id) || 0, req.admin.name)) return res.status(404).json({ error: 'This key was already removed.' });
    return res.status(204).end();
  });

  return router;
}
