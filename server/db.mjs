// Storage for accounts, friends and saved games.
// Uses the SQLite engine built into Node 22+, so there is nothing extra to install: one file on disk.
// Every query lives in this file, so moving to Postgres later means rewriting only this file.
import { DatabaseSync } from 'node:sqlite';

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL, code TEXT UNIQUE NOT NULL, created INTEGER NOT NULL,
      played INTEGER NOT NULL DEFAULT 0, won INTEGER NOT NULL DEFAULT 0, apple_refresh TEXT, apple_client TEXT);
    CREATE TABLE IF NOT EXISTS identities (provider TEXT NOT NULL, subject TEXT NOT NULL, user_id TEXT NOT NULL, label TEXT, PRIMARY KEY (provider, subject));
    CREATE INDEX IF NOT EXISTS identities_user ON identities (user_id);
    CREATE TABLE IF NOT EXISTS friends (a TEXT NOT NULL, b TEXT NOT NULL, PRIMARY KEY (a, b));
    CREATE TABLE IF NOT EXISTS email_codes (email TEXT PRIMARY KEY, hash TEXT NOT NULL, expires INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS push (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, platform TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS rooms (code TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0, pace TEXT NOT NULL DEFAULT 'live');
    CREATE TABLE IF NOT EXISTS room_members (code TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (code, user_id));
    CREATE TABLE IF NOT EXISTS versus (a TEXT NOT NULL, b TEXT NOT NULL, games INTEGER NOT NULL DEFAULT 0, a_won INTEGER NOT NULL DEFAULT 0, b_won INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (a, b));
    CREATE INDEX IF NOT EXISTS room_members_user ON room_members (user_id);
    CREATE TABLE IF NOT EXISTS promo (code TEXT PRIMARY KEY, note TEXT, created INTEGER NOT NULL, used_by TEXT, used_at INTEGER, revoked INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS promo_user ON promo (used_by);
    CREATE TABLE IF NOT EXISTS purchases (user_id TEXT NOT NULL, item TEXT NOT NULL, checked INTEGER NOT NULL, PRIMARY KEY (user_id, item));
  `);
  // Columns added after the first release are added here, so an existing database upgrades itself.
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!cols.includes('epoch')) db.exec('ALTER TABLE users ADD COLUMN epoch INTEGER NOT NULL DEFAULT 0');
  if (!cols.includes('seen')) db.exec('ALTER TABLE users ADD COLUMN seen INTEGER NOT NULL DEFAULT 0');
  if (!cols.includes('store_checked')) db.exec('ALTER TABLE users ADD COLUMN store_checked INTEGER NOT NULL DEFAULT 0');
  const cache = new Map(); // prepared statements are compiled once and reused
  const q = (sql) => { let st = cache.get(sql); if (!st) { st = db.prepare(sql); cache.set(sql, st); } return st; };
  const one = (sql, ...a) => q(sql).get(...a) || null;
  const all = (sql, ...a) => q(sql).all(...a);
  const run = (sql, ...a) => q(sql).run(...a);

  return {
    user: (id) => one('SELECT * FROM users WHERE id = ?', id),
    userByCode: (code) => one('SELECT * FROM users WHERE code = ?', code),
    createUser: (u) => run('INSERT INTO users (id, name, code, created) VALUES (?, ?, ?, ?)', u.id, u.name, u.code, Date.now()),
    // Store purchases, as confirmed with the app stores. One row per thing an account owns.
    purchasesOf: (userId) => all('SELECT item FROM purchases WHERE user_id = ? ORDER BY item', userId).map((r) => r.item),
    setPurchases: (userId, items) => { run('DELETE FROM purchases WHERE user_id = ?', userId); for (const it of items) run('INSERT OR IGNORE INTO purchases (user_id, item, checked) VALUES (?, ?, ?)', userId, it, Date.now()); run('UPDATE users SET store_checked = ? WHERE id = ?', Date.now(), userId); },
    // Promo codes: each code gives one account every premium feature, until it is revoked.
    createPromo: (code, note) => run('INSERT INTO promo (code, note, created) VALUES (?, ?, ?)', code, note || null, Date.now()),
    promo: (code) => one('SELECT * FROM promo WHERE code = ?', code),
    redeemPromo: (code, userId) => run('UPDATE promo SET used_by = ?, used_at = ? WHERE code = ? AND used_by IS NULL AND revoked = 0', userId, Date.now(), code).changes > 0,
    revokePromo: (code) => run('UPDATE promo SET revoked = 1 WHERE code = ?', code).changes > 0,
    promos: () => all('SELECT p.code, p.note, p.created, p.used_at, p.revoked, u.name AS used_name FROM promo p LEFT JOIN users u ON u.id = p.used_by ORDER BY p.created DESC LIMIT 500'),
    isPremium: (userId) => !!one('SELECT 1 AS x FROM promo WHERE used_by = ? AND revoked = 0', userId),
    movePromos: (from, to) => run('UPDATE promo SET used_by = ? WHERE used_by = ?', to, from),
    touch: (id, t) => run('UPDATE users SET seen = ? WHERE id = ?', t, id),
    bumpEpoch: (id) => run('UPDATE users SET epoch = epoch + 1 WHERE id = ?', id),
    /** Remove guest accounts (no sign-in attached, no friends) that have not been used since `before`. */
    sweepGuests: (before) => run(`DELETE FROM users WHERE created < ? AND seen < ? AND id NOT IN (SELECT user_id FROM identities) AND id NOT IN (SELECT a FROM friends)
      AND id NOT IN (SELECT user_id FROM room_members) AND id NOT IN (SELECT used_by FROM promo WHERE used_by IS NOT NULL)`, before, before),
    sweepCodes: (t) => run('DELETE FROM email_codes WHERE expires < ?', t),
    rename: (id, name) => run('UPDATE users SET name = ? WHERE id = ?', name, id),
    setApple: (id, refresh, client) => run('UPDATE users SET apple_refresh = ?, apple_client = ? WHERE id = ?', refresh, client, id),
    addResult: (id, won) => run('UPDATE users SET played = played + 1, won = won + ? WHERE id = ?', won ? 1 : 0, id),

    /** Record one game between two players who were on opposite sides. Stored once per pair, lower id first. */
    addVersus: (x, y, xWon, yWon) => {
      const [a, b, aw, bw] = x < y ? [x, y, xWon, yWon] : [y, x, yWon, xWon];
      run('INSERT OR IGNORE INTO versus (a, b) VALUES (?, ?)', a, b);
      run('UPDATE versus SET games = games + 1, a_won = a_won + ?, b_won = b_won + ? WHERE a = ? AND b = ?', aw ? 1 : 0, bw ? 1 : 0, a, b);
    },
    /** How `me` has done against `other`: games together on opposite sides, won and lost. */
    versus: (me, other) => {
      const r = me < other ? one('SELECT games, a_won AS won, b_won AS lost FROM versus WHERE a = ? AND b = ?', me, other) : one('SELECT games, b_won AS won, a_won AS lost FROM versus WHERE a = ? AND b = ?', other, me);
      return r || { games: 0, won: 0, lost: 0 };
    },

    identity: (provider, subject) => one('SELECT * FROM identities WHERE provider = ? AND subject = ?', provider, subject),
    identities: (userId) => all('SELECT provider, label FROM identities WHERE user_id = ?', userId),
    addIdentity: (provider, subject, userId, label) => run('INSERT OR REPLACE INTO identities (provider, subject, user_id, label) VALUES (?, ?, ?, ?)', provider, subject, userId, label || null),

    friends: (id) => all('SELECT u.id, u.name FROM friends f JOIN users u ON u.id = f.b WHERE f.a = ? ORDER BY u.name', id),
    addFriend: (a, b) => { run('INSERT OR IGNORE INTO friends (a, b) VALUES (?, ?)', a, b); run('INSERT OR IGNORE INTO friends (a, b) VALUES (?, ?)', b, a); },
    removeFriend: (a, b) => { run('DELETE FROM friends WHERE a = ? AND b = ?', a, b); run('DELETE FROM friends WHERE a = ? AND b = ?', b, a); },
    areFriends: (a, b) => !!one('SELECT 1 AS x FROM friends WHERE a = ? AND b = ?', a, b),

    emailCode: (email) => one('SELECT * FROM email_codes WHERE email = ?', email),
    setEmailCode: (email, hash, expires) => run('INSERT OR REPLACE INTO email_codes (email, hash, expires, tries) VALUES (?, ?, ?, 0)', email, hash, expires),
    bumpEmailTries: (email) => run('UPDATE email_codes SET tries = tries + 1 WHERE email = ?', email),
    clearEmailCode: (email) => run('DELETE FROM email_codes WHERE email = ?', email),

    pushTokens: (userId) => all('SELECT token, platform FROM push WHERE user_id = ?', userId),
    setPush: (token, userId, platform) => run('INSERT OR REPLACE INTO push (token, user_id, platform) VALUES (?, ?, ?)', token, userId, platform),
    dropPush: (token) => run('DELETE FROM push WHERE token = ?', token),

    room: (code) => one('SELECT * FROM rooms WHERE code = ?', code),
    saveRoom: (code, data, done, pace, memberIds) => {
      run('INSERT OR REPLACE INTO rooms (code, data, updated, done, pace) VALUES (?, ?, ?, ?, ?)', code, data, Date.now(), done ? 1 : 0, pace);
      for (const id of memberIds) run('INSERT OR IGNORE INTO room_members (code, user_id) VALUES (?, ?)', code, id);
    },
    leaveRoomForGood: (code, userId) => run('DELETE FROM room_members WHERE code = ? AND user_id = ?', code, userId),
    roomsOf: (userId) => all('SELECT r.code, r.data, r.updated, r.pace FROM rooms r JOIN room_members m ON m.code = r.code WHERE m.user_id = ? AND r.done = 0 ORDER BY r.updated DESC LIMIT 30', userId),
    sweepRooms: (liveBefore, asyncBefore) => {
      const old = all("SELECT code FROM rooms WHERE (pace = 'live' AND updated < ?) OR updated < ? OR (done = 1 AND updated < ?)", liveBefore, asyncBefore, liveBefore);
      for (const r of old) { run('DELETE FROM rooms WHERE code = ?', r.code); run('DELETE FROM room_members WHERE code = ?', r.code); }
      return old.length;
    },

    /** Remove everything tied to an account. Saved games keep the seat, played by a bot. */
    deleteUser: (id) => {
      run('DELETE FROM identities WHERE user_id = ?', id);
      run('DELETE FROM friends WHERE a = ? OR b = ?', id, id);
      run('DELETE FROM versus WHERE a = ? OR b = ?', id, id);
      run('DELETE FROM push WHERE user_id = ?', id);
      run('DELETE FROM purchases WHERE user_id = ?', id);
      run('DELETE FROM room_members WHERE user_id = ?', id);
      run('DELETE FROM users WHERE id = ?', id);
    },
    close: () => db.close(),
  };
}
