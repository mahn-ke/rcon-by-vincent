import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createAuth } from '../admin/auth.js';
import { createApp } from '../app.js';
import { openStore } from '../db.js';

const listen = (handler) => new Promise((resolve) => {
  const server = http.createServer(handler).listen(0, '127.0.0.1', () => resolve(server));
});
const urlOf = (server) => `http://127.0.0.1:${server.address().port}`;

// A local stand-in for Keycloak that checks the client secret and PKCE
async function fakeKeycloak() {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const codes = new Map();
  const server = await listen(async (req, res) => {
    const issuer = urlOf(server);
    const json = (value, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (req.url === '/.well-known/openid-configuration') {
      return json({ issuer, authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/certs` });
    }
    if (req.url === '/certs') return json({ keys: [jwk] });
    let body = '';
    for await (const chunk of req) body += chunk;
    const form = new URLSearchParams(body);
    const grant = codes.get(form.get('code'));
    const challenge = createHash('sha256').update(form.get('code_verifier') || '').digest('base64url');
    if (!grant || form.get('client_secret') !== 'secret' || challenge !== grant.challenge) return json({}, 400);
    const sign = (claims, audience) => new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(issuer).setAudience(audience).setIssuedAt().setExpirationTime('5m').sign(privateKey);
    return json({
      id_token: await sign({ sub: 'u1', preferred_username: grant.name, nonce: grant.nonce, azp: 'client' }, 'client'),
      access_token: await sign({ sub: 'u1', azp: 'client', resource_access: grant.access }, 'account')
    });
  });
  return { server, codes };
}

const admin = { name: 'example-admin', access: { 'realm-management': { roles: ['view-users', 'manage-users'] } } };
const plain = { name: 'example-user', access: { account: { roles: ['manage-users'] }, 'realm-management': { roles: ['view-users'] } } };
const STEVE = { name: 'MHF_Steve', uuid: 'c06f8906-4c8a-4911-9c29-ea1dbd1aab82' };

async function setup(t, { approve = async () => {} } = {}) {
  const keycloak = await fakeKeycloak();
  const store = openStore(':memory:');
  const approved = [];
  let app;
  const server = await listen((req, res) => app(req, res));
  const base = urlOf(server);
  app = createApp({
    store,
    auth: createAuth({ store, issuer: urlOf(keycloak.server), clientId: 'client', clientSecret: 'secret', baseUrl: base, roleClient: 'realm-management', role: 'manage-users' }),
    lookUpPlayer: async (name) => (name.toLowerCase() === 'mhf_steve' ? STEVE : null),
    approve: async (player) => { await approve(player); approved.push(player); }
  });
  t.after(() => { server.close(); keycloak.server.close(); store.close(); });

  const signIn = async (user) => {
    const start = await fetch(`${base}/admin/login`, { redirect: 'manual' });
    const target = new URL(start.headers.get('location'));
    keycloak.codes.set('code', { ...user, nonce: target.searchParams.get('nonce'), challenge: target.searchParams.get('code_challenge') });
    const callback = await fetch(`${base}/admin/callback?${new URLSearchParams({ code: 'code', state: target.searchParams.get('state') })}`, {
      redirect: 'manual', headers: { Cookie: start.headers.get('set-cookie').split(';')[0] }
    });
    const cookie = callback.headers.getSetCookie().find((value) => value.startsWith('rcon_admin='))?.split(';')[0];
    return { callback, cookie };
  };
  const adminApi = async () => {
    const { cookie } = await signIn(admin);
    return async (path, method = 'GET', body) => {
      const response = await fetch(`${base}/admin/api${path}`, {
        method, headers: { Cookie: cookie, Origin: base, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body)
      });
      return { status: response.status, body: response.status === 204 ? null : await response.json() };
    };
  };
  const join = (secret, username = 'mhf_steve') => fetch(`${base}/allowlist/add`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, secret })
  }).then((response) => response.status);
  return { base, store, signIn, adminApi, join, approved };
}

test('the public page has no hint of a login', async (t) => {
  const { base } = await setup(t);
  const response = await fetch(base);
  assert.equal(response.status, 200);
  const page = await response.text();
  assert.match(page, /allowlistForm/);
  assert.doesNotMatch(page, /admin|sign in|log ?in/i);
});

test('/admin starts the login; only admins get in, others go back to /', async (t) => {
  const { base, signIn } = await setup(t);
  const page = await fetch(`${base}/admin`, { redirect: 'manual' });
  assert.equal(page.status, 302);
  assert.equal(page.headers.get('location'), '/admin/login');
  assert.equal((await fetch(`${base}/admin/api/state`)).status, 401);

  const refused = await signIn(plain);
  assert.equal(refused.callback.headers.get('location'), '/');
  assert.equal(refused.cookie, undefined);

  const allowed = await signIn(admin);
  assert.equal(allowed.callback.headers.get('location'), '/admin');
  const panel = await fetch(`${base}/admin`, { headers: { Cookie: allowed.cookie } });
  assert.equal(panel.status, 200);
  assert.match(await panel.text(), /Audit log/);
});

test('there is no valid key at first', async (t) => {
  const { store, join, approved } = await setup(t);
  assert.deepEqual(store.listKeys(), []);
  for (const secret of ['', 'undefined', 'x']) assert.equal(await join(secret), 403);
  assert.deepEqual(approved, []);
});

test('a key works repeatedly until it is removed; the audit log stays', async (t) => {
  const { store, adminApi, join, approved } = await setup(t);
  const api = await adminApi();
  const first = (await api('/keys', 'POST', { name: '  Example   Person ', secret: ' Example-key 1ä! ' })).body;
  await api('/keys', 'POST', { name: 'Someone Else', secret: 'example-key-2' });
  assert.equal(first.name, 'Example Person');
  assert.equal(await join('Example-key 1ä!'), 200);
  assert.equal(await join(' Example-key 1ä! '), 200);
  assert.equal(await join('example-key 1ä!'), 403);
  assert.deepEqual(approved, [STEVE, STEVE]);
  assert.equal((await api('/state')).body.keys.find(({ id }) => id === first.id).players, 1);

  assert.equal((await api(`/keys/${first.id}`, 'DELETE')).status, 204);
  assert.equal((await api(`/keys/${first.id}`, 'DELETE')).status, 404);
  assert.equal(await join('Example-key 1ä!'), 403);
  assert.equal(await join('example-key-2'), 200);

  const { keys, audit } = (await api('/state')).body;
  assert.deepEqual(keys.map(({ name }) => name), ['Someone Else']);
  assert.deepEqual(audit.map(({ event, keyName, player, admin: by }) => [event, keyName, player, by]), [
    ['player_added', 'Someone Else', 'MHF_Steve', null],
    ['key_removed', 'Example Person', null, 'example-admin'],
    ['player_added', 'Example Person', 'MHF_Steve', null],
    ['player_added', 'Example Person', 'MHF_Steve', null],
    ['key_added', 'Someone Else', null, 'example-admin'],
    ['key_added', 'Example Person', null, 'example-admin']
  ]);
  assert.doesNotMatch(JSON.stringify({ keys, audit, rows: store.db.prepare('SELECT * FROM keys').all() }), /example-key/i);
});

test('the database refuses to delete or rewrite history', async (t) => {
  const { store } = await setup(t);
  store.addKey('Example', 'example-key', 'example-admin');
  assert.throws(() => store.db.exec('DELETE FROM audit'), /append-only/);
  assert.throws(() => store.db.exec("UPDATE audit SET key_name = 'x'"), /append-only/);
  assert.throws(() => store.db.exec('DELETE FROM keys'), /never deleted/);
});

test('display names and secret keys must be valid and unique among active keys', async (t) => {
  const { adminApi, join } = await setup(t);
  const api = await adminApi();
  const add = (name, secret) => api('/keys', 'POST', { name, secret });
  assert.equal((await add(' ', 'example-key')).status, 400);
  assert.equal((await add('x'.repeat(61), 'example-key')).status, 400);
  assert.equal((await add('Example', undefined)).status, 400);
  assert.equal((await add('Example', ' short   ')).status, 400);
  const { body } = await add('Example', 'example-key');
  assert.equal((await add('example', 'another-key')).status, 409);
  assert.equal((await add('Another', 'example-key')).status, 409);
  await api(`/keys/${body.id}`, 'DELETE');
  assert.equal((await add('example', 'example-key')).status, 201);
  assert.equal(await join('example-key'), 200);
});

test('other sites cannot use an admin\'s session', async (t) => {
  const { base, signIn, store } = await setup(t);
  const { cookie } = await signIn(admin);
  const post = (headers) => fetch(`${base}/admin/api/keys`, { method: 'POST', headers: { Cookie: cookie, ...headers }, body: '{"name":"x"}' });
  assert.equal((await post({ Origin: 'https://evil.test', 'Content-Type': 'application/json' })).status, 403);
  assert.equal((await post({ Origin: base, 'Content-Type': 'text/plain' })).status, 403);
  assert.deepEqual(store.listKeys(), []);
});

test('failures are logged as failed, unknown accounts and bad names not at all', async (t) => {
  const { store, join } = await setup(t, { approve: async () => { throw new Error('offline'); } });
  const secret = 'example-key';
  store.addKey('Example', secret, 'example-admin');
  assert.equal(await join(secret, 'zz_no_such'), 400);
  assert.equal(await join(secret, 'a b; op me'), 400);
  assert.equal(await join(secret), 502);
  const players = store.listAudit().filter(({ event }) => event === 'player_added');
  assert.deepEqual(players.map(({ player, status }) => [player, status]), [['MHF_Steve', 'failed']]);
});
