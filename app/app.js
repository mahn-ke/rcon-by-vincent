import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAdminRouter } from './admin/routes.js';

const LANDING_PAGE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public', 'index.html');

export function createApp({ store, auth, lookUpPlayer, approve }) {
  const app = express();
  app.disable('x-powered-by');

  app.get('/healthz', (req, res) => res.json({ ok: true }));
  app.get('/', (req, res) => res.sendFile(LANDING_PAGE));
  app.use('/admin', createAdminRouter({ auth, store }));

  // Player names are only kept in the audit log, not in the container's log
  app.post('/allowlist/add', express.json({ limit: '4kb' }), async (req, res) => {
    const fail = (status, reason) => {
      console.warn(`Allowlist request refused: ${reason}`);
      return res.status(status).json({ error: 'Something went wrong, please try again later.' });
    };
    const { username, secret } = req.body ?? {};
    if (typeof username !== 'string' || typeof secret !== 'string') return fail(400, 'incomplete request');

    const key = store.findKey(secret.trim());
    if (!key) return fail(403, 'unknown or removed key');
    // Minecraft usernames are 3-16 characters, alphanumeric and underscore
    if (!/^[a-zA-Z0-9_]{3,16}$/.test(username)) return fail(400, 'invalid username');

    let player;
    try {
      player = await lookUpPlayer(username);
    } catch (error) {
      return fail(502, error.message);
    }
    if (!player) return fail(400, 'no such Minecraft account');

    const entry = store.startPlayer(key, player);
    try {
      await approve(player);
    } catch (error) {
      store.finishPlayer(entry, false);
      return fail(502, error.message);
    }
    store.finishPlayer(entry, true);
    console.log(`Player added with key ${key.id}`);
    return res.json({ success: true });
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status >= 400 && error.status < 500 ? error.status : 500;
    if (status === 500) console.error(error);
    return res.status(status).json({ error: 'Something went wrong, please try again later.' });
  });
  return app;
}
