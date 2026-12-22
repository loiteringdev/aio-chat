import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { Experience } from './experience';
import type { LocalConfig } from './local';

// All credentials here are high-entropy server-generated values, never passwords.
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const id = () => randomUUID();
export function database(local?: LocalConfig) {
  if (!local) return new DatabaseSync(':memory:');
  mkdirSync('.data', { recursive: true, mode: 0o700 });
  // Local preview projects can reuse numeric IDs after a reset. Fail closed on key changes.
  return new DatabaseSync(`.data/access-v1-${digest(local.apiKey)}.sqlite`);
}

export type Owner = { id: string; threads: Grants };
type Chat = { threadId: string; updated: number; pending?: true };

// One owner per conversation. No content, provider credentials or agent state.
// Both processes consult the same rows; a bearer is not a cached list of grants.
class Grants {
  constructor(
    private db: DatabaseSync,
    private owner: string,
  ) {}
  list(): Chat[] {
    const rows = this.db
      .prepare(
        `SELECT thread, updated, status FROM grants
      WHERE owner=? AND status!='revoked' ORDER BY updated DESC, rowid DESC`,
      )
      .all(this.owner);
    return rows.map((row) => ({
      threadId: String(row.thread),
      updated: Number(row.updated),
      ...(row.status === 'deleting' ? { pending: true as const } : {}),
    }));
  }
  add(thread: string) {
    this.db.prepare("INSERT INTO grants VALUES (?, ?, ?, 'active')").run(thread, this.owner, Date.now());
  }
  has(thread: string) {
    return !!this.db
      .prepare("SELECT 1 FROM grants WHERE owner=? AND thread=? AND status='active'")
      .get(this.owner, thread);
  }
  touch(thread: string) {
    return (
      this.db
        .prepare("UPDATE grants SET updated=? WHERE owner=? AND thread=? AND status='active'")
        .run(Date.now(), this.owner, thread).changes === 1
    );
  }
  beginDelete(thread: string) {
    return (
      this.db
        .prepare(
          "UPDATE grants SET status='deleting' WHERE owner=? AND thread=? AND status IN ('active','deleting')",
        )
        .run(this.owner, thread).changes === 1
    );
  }
  finishDelete(thread: string) {
    this.db
      .prepare("DELETE FROM grants WHERE owner=? AND thread=? AND status='deleting'")
      .run(this.owner, thread);
  }
}

export class Access {
  private scope: string;
  constructor(
    private db: DatabaseSync,
    placement: Experience,
  ) {
    const { environment, app, experience, placement: name } = placement;
    this.scope = JSON.stringify([environment, app, experience, name]);
    db.exec(`PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS subjects (
        owner TEXT PRIMARY KEY, scope TEXT NOT NULL, subject TEXT NOT NULL, demo_key TEXT UNIQUE, UNIQUE(scope,subject)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS logins (
        cookie TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES subjects(owner), expires INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS credentials (
        hash TEXT PRIMARY KEY, cookie TEXT NOT NULL REFERENCES logins(cookie) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK(kind IN ('code','token')), expires INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS by_cookie ON credentials(cookie);
      CREATE TABLE IF NOT EXISTS grants (
        thread TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES subjects(owner), updated INTEGER NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('active','revoked','deleting'))
      ) STRICT;
      CREATE INDEX IF NOT EXISTS by_owner ON grants(owner, status);`);
  }
  private transaction<T>(fn: () => T) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  // A delegated identity comes from the active grant, never from message text or forwardedProps.
  activeSubject(thread: string) {
    const row = this.db
      .prepare(
        `SELECT subject FROM grants JOIN subjects USING(owner)
      WHERE scope=? AND thread=? AND status='active'`,
      )
      .get(this.scope, thread);
    if (!row) throw new Error('No active subject');
    return String(row.subject);
  }
  // Local operator action only, never mounted on the browser API. One grant per thread.
  revoke(thread: string) {
    return (
      this.db
        .prepare(
          `UPDATE grants SET status='revoked' WHERE thread=? AND status='active'
      AND owner IN (SELECT owner FROM subjects WHERE scope=?)`,
        )
        .run(thread, this.scope).changes === 1
    );
  }
  prune() {
    this.db.prepare('DELETE FROM credentials WHERE expires<=?').run(Date.now());
    this.db.prepare('DELETE FROM logins WHERE expires<=?').run(Date.now());
  }
  signedIn(cookie: string) {
    return !!this.db
      .prepare(
        `SELECT 1 FROM logins JOIN subjects USING(owner)
      WHERE cookie=? AND scope=? AND expires>?`,
      )
      .get(digest(cookie), this.scope, Date.now());
  }
  // Server-side integration point. Only accept an opaque, non-reassigned subject
  // from a verified host session. Never take it from the bootstrap request.
  signInSubject(previous: string, subject: string) {
    return this.transaction(() => this.createLogin(previous, this.resolve(subject)));
  }
  private resolve(subject: string) {
    if (!subject.trim()) throw new Error('Missing host subject');
    this.db
      .prepare(
        `INSERT INTO subjects(owner,scope,subject) VALUES(?,?,?)
        ON CONFLICT(scope,subject) DO NOTHING`,
      )
      .run(id(), this.scope, subject);
    return String(
      this.db.prepare('SELECT owner FROM subjects WHERE scope=? AND subject=?').get(this.scope, subject)!
        .owner,
    );
  }
  // External login references stay with the host; all frames from that login
  // share its absolute expiry and can be revoked together across tabs.
  bootstrap(subject: string, expires: number, previous?: string) {
    return this.transaction(() => {
      const until = Math.min(expires, Date.now() + 3600_000);
      if (until <= Date.now()) throw new Error('Expired host login');
      let reference = previous;
      if (reference) {
        const row = this.db
          .prepare(
            `SELECT subject FROM logins JOIN subjects USING(owner)
          WHERE cookie=? AND scope=? AND expires>?`,
          )
          .get(digest(reference), this.scope, Date.now());
        if (row && row.subject !== subject) throw new Error('Login mismatch');
        if (!row) reference = undefined;
      }
      if (!reference) reference = this.createLogin('', this.resolve(subject), until);
      else {
        // A host can shorten a login, never extend existing bearers by reminting a code.
        const cookie = digest(reference);
        this.db.prepare('UPDATE logins SET expires=min(expires,?) WHERE cookie=?').run(until, cookie);
        this.db.prepare('UPDATE credentials SET expires=min(expires,?) WHERE cookie=?').run(until, cookie);
      }
      const code = this.mint(reference);
      if (!code) throw new Error('Cannot issue code');
      return { reference, code };
    });
  }
  private createLogin(previous: string, owner: string, expires = Date.now() + 8 * 3600_000) {
    this.logout(previous);
    const cookie = id();
    this.db.prepare('INSERT INTO logins VALUES(?,?,?)').run(digest(cookie), owner, expires);
    return cookie;
  }
  // Synthetic host only. First visit supplies a new subject; returning visitors
  // prove possession of a key, never knowledge of a subject or a provider ID.
  login(previous: string, key?: string) {
    if (key === undefined) return this.signInSubject(previous, id());
    return this.transaction(() => {
      const row = this.db
        .prepare('SELECT owner FROM subjects WHERE scope=? AND demo_key=?')
        .get(this.scope, digest(key));
      if (row) return this.createLogin(previous, String(row.owner));
    });
  }
  issueKey(cookie: string) {
    const key = id();
    const result = this.db
      .prepare(
        `UPDATE subjects SET demo_key=? WHERE scope=? AND owner IN
      (SELECT owner FROM logins WHERE cookie=? AND expires>?)`,
      )
      .run(digest(key), this.scope, digest(cookie), Date.now());
    if (result.changes) return key;
  }
  logout(cookie: string) {
    this.db
      .prepare('DELETE FROM logins WHERE cookie=? AND owner IN (SELECT owner FROM subjects WHERE scope=?)')
      .run(digest(cookie), this.scope);
  }
  mint(cookie: string) {
    const code = id();
    const now = Date.now();
    const result = this.db
      .prepare(
        `INSERT INTO credentials SELECT ?, cookie, 'code', min(expires, ?)
      FROM logins JOIN subjects USING(owner) WHERE cookie=? AND scope=? AND expires>?`,
      )
      .run(digest(code), now + 30_000, digest(cookie), this.scope, now);
    if (result.changes) return code;
  }
  exchange(code: string) {
    return this.transaction(() => {
      const now = Date.now();
      const login = this.db
        .prepare(
          `SELECT cookie, logins.expires AS expires FROM credentials
        JOIN logins USING(cookie) JOIN subjects USING(owner)
        WHERE hash=? AND kind='code' AND scope=? AND credentials.expires>? AND logins.expires>?`,
        )
        .get(digest(code), this.scope, now, now);
      if (!login) return;
      this.db.prepare('DELETE FROM credentials WHERE hash=?').run(digest(code));
      const token = id();
      const expires = Math.min(Number(login.expires), now + 15 * 60_000);
      this.db
        .prepare("INSERT INTO credentials VALUES (?,?,'token',?)")
        .run(digest(token), login.cookie, expires);
      return { token, expires };
    });
  }
  session(token: string): Owner | undefined {
    const now = Date.now();
    const row = this.db
      .prepare(
        `SELECT owner FROM credentials JOIN logins USING(cookie) JOIN subjects USING(owner)
      WHERE hash=? AND kind='token' AND scope=? AND credentials.expires>? AND logins.expires>?`,
      )
      .get(digest(token), this.scope, now, now);
    if (row) return { id: String(row.owner), threads: new Grants(this.db, String(row.owner)) };
  }
}
