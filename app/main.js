import path from 'node:path';
import { createAuth } from './admin/auth.js';
import { createApp } from './app.js';
import { openStore } from './db.js';
import { createMinecraft, lookUpPlayer } from './minecraft.js';

const PORT = process.env.PORT || 3000;
const store = openStore(path.join(process.env.DATA_DIR || path.join(process.cwd(), 'data'), 'allowlist.sqlite'));
const auth = createAuth({
  store,
  issuer: process.env.OAUTH_URL,
  clientId: process.env.OAUTH_CLIENT_ID,
  clientSecret: process.env.OAUTH_CLIENT_SECRET,
  baseUrl: process.env.APP_BASE_URL,
  roleClient: process.env.ADMIN_ROLE_CLIENT || 'realm-management',
  role: process.env.ADMIN_ROLE || 'manage-users'
});
if (!auth.configured) console.warn('Admin page disabled: OAUTH_URL, OAUTH_CLIENT_ID, OAUTH_CLIENT_SECRET and APP_BASE_URL are required');
const minecraft = createMinecraft({ server: process.env.RCON_SERVER, password: process.env.RCON_PASSWORD });

createApp({ store, auth, lookUpPlayer, approve: minecraft.approve }).listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});
