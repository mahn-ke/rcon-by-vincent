// SQLite store for secret keys, the audit log and admin sessions.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomInt, randomBytes } from 'node:crypto';

const SESSION_COOKIE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
// Without characters that look alike (0/O, 1/I/L)
const KEY_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const hash = (value) => createHash('sha256').update(value).digest('hex');
const randomKey = () => Array.from({ length: 4 }, () =>
  Array.from({ length: 5 }, () => KEY_ALPHABET[randomInt(KEY_ALPHABET.length)]).join('')).join('-');
// Case, spaces and dashes don't matter when a key is typed in
const normalizeKey = (secret) => secret.toUpperCase().replace(/[^0-9A-Z]/g, '');

export function openStore(file, { now = Date.now } = {}) {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  // Removed keys keep their row, and audit entries copy the key's name; the
  // triggers make sure no code path can delete from either or rewrite who did what.
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      removed_at INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS active_key_names ON keys (name COLLATE NOCASE) WHERE removed_at IS NULL;
    CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL,
      event TEXT NOT NULL CHECK (event IN ('key_added', 'key_removed', 'player_added')),
      key_id INTEGER NOT NULL REFERENCES keys (id),
      key_name TEXT NOT NULL,
      admin TEXT,
      player TEXT,
      player_uuid TEXT,
      status TEXT NOT NULL CHECK (status IN ('pending', 'done', 'failed'))
    );
    CREATE TRIGGER IF NOT EXISTS keep_keys BEFORE DELETE ON keys
      BEGIN SELECT RAISE(ABORT, 'keys are never deleted'); END;
    CREATE TRIGGER IF NOT EXISTS keep_audit BEFORE DELETE ON audit
      BEGIN SELECT RAISE(ABORT, 'the audit log is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS keep_audit_entries BEFORE UPDATE OF id, at, event, key_id, key_name, admin, player, player_uuid ON audit
      BEGIN SELECT RAISE(ABORT, 'the audit log is append-only'); END;
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      subject TEXT NOT NULL,
      name TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
  `);

  const statements = {
    listKeys: db.prepare(`SELECT id, name, created_at AS createdAt,
      (SELECT COUNT(DISTINCT player_uuid) FROM audit WHERE key_id = keys.id AND event = 'player_added' AND status = 'done') AS players
      FROM keys WHERE removed_at IS NULL ORDER BY name COLLATE NOCASE`),
    activeKeyById: db.prepare('SELECT id, name FROM keys WHERE id = ? AND removed_at IS NULL'),
    activeKeyByName: db.prepare('SELECT id FROM keys WHERE name = ? COLLATE NOCASE AND removed_at IS NULL'),
    activeKeyByHash: db.prepare('SELECT id, name FROM keys WHERE hash = ? AND removed_at IS NULL'),
    insertKey: db.prepare('INSERT INTO keys (name, hash, created_at) VALUES (?, ?, ?)'),
    removeKey: db.prepare('UPDATE keys SET removed_at = ? WHERE id = ?'),
    insertAudit: db.prepare(`INSERT INTO audit (at, event, key_id, key_name, admin, player, player_uuid, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
    setStatus: db.prepare("UPDATE audit SET status = ? WHERE id = ? AND status = 'pending'"),
    listAudit: db.prepare(`SELECT id, at, event, key_id AS keyId, key_name AS keyName, admin, player, player_uuid AS playerUuid, status
      FROM audit ORDER BY id DESC`),
    insertSession: db.prepare('INSERT INTO sessions (id, subject, name, expires_at) VALUES (?, ?, ?, ?)'),
    getSession: db.prepare('SELECT subject, name, expires_at FROM sessions WHERE id = ?'),
    deleteSession: db.prepare('DELETE FROM sessions WHERE id = ?'),
    pruneSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?')
  };

  const transaction = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };

  return {
    db,

    listKeys: () => statements.listKeys.all(),
    listAudit: () => statements.listAudit.all(),
    hasKeyNamed: (name) => Boolean(statements.activeKeyByName.get(name)),

    // The secret itself is returned once and never stored.
    addKey(name, admin) {
      const secret = randomKey();
      return transaction(() => {
        const id = Number(statements.insertKey.run(name, hash(normalizeKey(secret)), now()).lastInsertRowid);
        statements.insertAudit.run(now(), 'key_added', id, name, admin, null, null, 'done');
        return { id, name, secret };
      });
    },

    removeKey(id, admin) {
      return transaction(() => {
        const key = statements.activeKeyById.get(id);
        if (!key) return false;
        statements.removeKey.run(now(), id);
        statements.insertAudit.run(now(), 'key_removed', id, key.name, admin, null, null, 'done');
        return true;
      });
    },

    findKey: (secret) => statements.activeKeyByHash.get(hash(normalizeKey(secret))) ?? null,

    // Written before the server is told, so nobody gets in without an entry.
    startPlayer: (key, player) =>
      Number(statements.insertAudit.run(now(), 'player_added', key.id, key.name, null, player.name, player.uuid, 'pending').lastInsertRowid),
    finishPlayer: (id, ok) => { statements.setStatus.run(ok ? 'done' : 'failed', id); },

    createSession({ subject, name }, ttlMs) {
      const cookie = randomBytes(32).toString('base64url');
      statements.insertSession.run(hash(cookie), subject, name, now() + ttlMs);
      return cookie;
    },

    getSession(cookie) {
      if (typeof cookie !== 'string' || !SESSION_COOKIE_PATTERN.test(cookie)) return null;
      const row = statements.getSession.get(hash(cookie));
      if (!row || row.expires_at <= now()) return null;
      return { subject: row.subject, name: row.name };
    },

    deleteSession(cookie) {
      if (typeof cookie === 'string' && SESSION_COOKIE_PATTERN.test(cookie)) statements.deleteSession.run(hash(cookie));
    },

    pruneSessions: () => { statements.pruneSessions.run(now()); },
    close: () => db.close()
  };
}
