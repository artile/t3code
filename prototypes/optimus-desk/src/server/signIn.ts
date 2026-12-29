// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date -- a plain Node program, with no Effect runtime
/**
 * One-time codes and sessions, on disk as hashes only. The CLI and the server both write here:
 * a code is its own file, so that unlinking it is what uses it up, and sessions.json changes only
 * under a lock, so that a renewal cannot bring back a session that the CLI revoked meanwhile.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
export const CODE_LIFE = 10 * MINUTE;
export const SESSION_LIFE = 90 * DAY;
const RENEW_AFTER = 60 * MINUTE;

export interface Session {
  readonly id: string;
  readonly hash: string;
  readonly createdAt: number;
  readonly usedAt: number;
  readonly expiresAt: number;
  readonly origin: string;
  readonly device: string;
}

const hashOf = (secret: string) => NodeCrypto.createHash("sha256").update(secret).digest("hex");
const sameHash = (left: string, right: string) => {
  const [a, b] = [Buffer.from(left, "hex"), Buffer.from(right, "hex")];
  return a.length === 32 && b.length === 32 && NodeCrypto.timingSafeEqual(a, b);
};
const newSecret = () => NodeCrypto.randomBytes(32).toString("base64url");
const isSecret = (value: unknown): value is string =>
  typeof value === "string" && /^[\w-]{43}$/.test(value);
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

export function openSignIn(state: string) {
  const file = NodePath.join(state, "sessions.json");
  const lock = NodePath.join(state, "sessions.lock");
  const codes = NodePath.join(state, "codes");
  let known: readonly Session[] = [];
  let version = "";

  const load = (): readonly Session[] => {
    try {
      const info = NodeFS.statSync(file, { bigint: true });
      const next = `${info.ino}:${info.mtimeNs}:${info.size}`;
      if (next !== version) {
        known = JSON.parse(NodeFS.readFileSync(file, "utf8")) as Session[];
        version = next;
      }
    } catch (error) {
      if (!missing(error)) console.error("sessions.json is unreadable, nobody is signed in", error);
      known = [];
      version = "";
    }
    return known;
  };
  const live = () => load().filter((session) => session.expiresAt > Date.now());

  const change = (next: (sessions: readonly Session[]) => readonly Session[]) => {
    const pause = new Int32Array(new SharedArrayBuffer(4));
    for (let attempt = 0; ; attempt++) {
      try {
        NodeFS.closeSync(NodeFS.openSync(lock, "wx", 0o600));
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        // The holder works for milliseconds, so an old lock is one that a killed process left.
        if (attempt >= 100) NodeFS.rmSync(lock, { force: true });
        else Atomics.wait(pause, 0, 0, 10);
      }
    }
    try {
      const temporary = `${file}.${process.pid}.new`;
      NodeFS.writeFileSync(temporary, JSON.stringify(next(live()), null, 1), { mode: 0o600 });
      NodeFS.renameSync(temporary, file);
    } finally {
      NodeFS.rmSync(lock, { force: true });
    }
  };

  return {
    newCode(): string {
      NodeFS.mkdirSync(codes, { recursive: true, mode: 0o700 });
      const code = newSecret();
      const entry = { hash: hashOf(code), expiresAt: Date.now() + CODE_LIFE };
      NodeFS.writeFileSync(
        NodePath.join(codes, `${NodeCrypto.randomBytes(8).toString("hex")}.json`),
        JSON.stringify(entry),
        {
          flag: "wx",
          mode: 0o600,
        },
      );
      return code;
    },

    /** Uses the code up and opens a session. Null: wrong, used or expired. */
    signIn(code: unknown, origin: string, device: string): { token: string } | null {
      const given = isSecret(code) ? hashOf(code) : null;
      let names: string[] = [];
      try {
        names = NodeFS.readdirSync(codes).filter((name) => name.endsWith(".json"));
      } catch (error) {
        if (!missing(error)) throw error;
      }
      let accepted = false;
      for (const name of names) {
        const path = NodePath.join(codes, name);
        try {
          const entry = JSON.parse(NodeFS.readFileSync(path, "utf8")) as {
            hash: string;
            expiresAt: number;
          };
          const expired = !(entry.expiresAt > Date.now());
          const right = given !== null && sameHash(entry.hash, given);
          if (expired || right) NodeFS.unlinkSync(path);
          if (right && !expired) accepted = true;
        } catch (error) {
          if (!missing(error)) console.error("a sign-in code is unreadable", name);
        }
      }
      if (!accepted) return null;
      const token = newSecret();
      const now = Date.now();
      const session: Session = {
        id: NodeCrypto.randomBytes(4).toString("hex"),
        hash: hashOf(token),
        createdAt: now,
        usedAt: now,
        expiresAt: now + SESSION_LIFE,
        origin,
        device: device.replace(/[^\x20-\x7e]/g, "").slice(0, 200),
      };
      change((sessions) => [...sessions, session]);
      return { token };
    },

    /** The session of a cookie's token. Use renews it, at most once an hour on disk. */
    find(token: string | undefined): Session | null {
      if (!isSecret(token)) return null;
      const hash = hashOf(token);
      let found: Session | null = null;
      for (const session of live()) if (sameHash(session.hash, hash)) found = session;
      return found;
    },
    renew(id: string) {
      const now = Date.now();
      const session = live().find((entry) => entry.id === id);
      if (!session || now - session.usedAt < RENEW_AFTER) return;
      change((sessions) =>
        sessions.map((entry) =>
          entry.id === id ? { ...entry, usedAt: now, expiresAt: now + SESSION_LIFE } : entry,
        ),
      );
    },
    isLive: (id: string) => live().some((session) => session.id === id),
    sessions: live,
    revoke(id: string | null): number {
      const before = live().length;
      if (id === null) NodeFS.rmSync(codes, { recursive: true, force: true });
      change((sessions) => (id === null ? [] : sessions.filter((session) => session.id !== id)));
      return before - live().length;
    },
  };
}
export type SignIn = ReturnType<typeof openSignIn>;
