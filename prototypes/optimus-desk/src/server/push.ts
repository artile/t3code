// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date -- a plain Node program, with no Effect runtime
/**
 * Zero-dependency Web Push (RFC 8291 aes128gcm + RFC 8292 VAPID ES256) for Optimus Desk.
 * Stores the VAPID keypair and device subscriptions in STATE/push.json (mode 0o600) and pushes
 * notifications with the current open card count whenever new cards enter the bridge state.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { Bridge, DeskCard } from "../shared/protocol.ts";
import { brief } from "./replies.ts";

const MAX_SUBSCRIPTIONS = 20;
const MAX_PAYLOAD_BYTES = 3500;
const PUSH_TIMEOUT_MS = 10_000;
const DEFAULT_SUBJECT = "mailto:optimus@warmdevs.com";

const ALLOWED_PUSH_HOST_SUFFIXES = [
  ".googleapis.com",
  ".push.services.mozilla.com",
  ".push.apple.com",
  ".notify.windows.com",
  ".push.samsungosp.com",
] as const;

export interface PushSubscriptionRecord {
  readonly endpoint: string;
  readonly keys: {
    readonly p256dh: string;
    readonly auth: string;
  };
  readonly device: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface VapidKeys {
  readonly publicKey: string;
  readonly jwk: NodeCrypto.JsonWebKey;
  readonly subject: string;
}

interface PushStoreFile {
  readonly vapid: VapidKeys;
  readonly subscriptions: readonly PushSubscriptionRecord[];
}

export interface PushPayload {
  readonly title: string;
  readonly body: string;
  readonly count: number;
  readonly tag: string;
  readonly url: string;
  readonly urgent?: boolean;
}

export interface PushSendSummary {
  readonly sent: number;
  readonly failed: number;
  readonly pruned: number;
  readonly error?: string;
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  if (url.port !== "" && url.port !== "443") return false;
  const host = url.hostname.toLowerCase();
  return ALLOWED_PUSH_HOST_SUFFIXES.some(
    (suffix) => host.endsWith(suffix) && host.length > suffix.length,
  );
}

export function generateVapidKeys(subject: string = DEFAULT_SUBJECT): VapidKeys {
  const { privateKey } = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = privateKey.export({ format: "jwk" });
  if (typeof jwk.x !== "string" || typeof jwk.y !== "string" || typeof jwk.d !== "string") {
    throw new Error("failed to export P-256 VAPID JWK");
  }
  const uncompressed = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(jwk.x, "base64url"),
    Buffer.from(jwk.y, "base64url"),
  ]);
  return {
    publicKey: uncompressed.toString("base64url"),
    jwk,
    subject,
  };
}

export function createVapidAuthorization(
  vapid: VapidKeys,
  endpoint: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): string {
  const audience = new URL(endpoint).origin;
  const header = Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })).toString("base64url");
  const claims = Buffer.from(
    JSON.stringify({ aud: audience, exp: nowSeconds + 12 * 3600, sub: vapid.subject }),
  ).toString("base64url");
  const input = `${header}.${claims}`;
  const key = NodeCrypto.createPrivateKey({ key: vapid.jwk, format: "jwk" });
  const signature = NodeCrypto.sign("sha256", Buffer.from(input, "ascii"), {
    key,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `vapid t=${input}.${signature}, k=${vapid.publicKey}`;
}

/**
 * Encrypts a push message body according to RFC 8291 (aes128gcm) + RFC 8188.
 * Optional `ephemeralPrivateKey` & `salt` allow deterministic RFC 8291 Appendix A verification in tests.
 */
export function encryptAes128Gcm(
  plaintext: Buffer,
  userPublicKeyBase64Url: string,
  authSecretBase64Url: string,
  options?: {
    readonly serverEcdh?: NodeCrypto.ECDH;
    readonly salt?: Buffer;
    readonly recordSize?: number;
  },
): Buffer {
  const userPublicKey = Buffer.from(userPublicKeyBase64Url, "base64url");
  const authSecret = Buffer.from(authSecretBase64Url, "base64url");
  if (userPublicKey.length !== 65 || userPublicKey[0] !== 0x04) {
    throw new Error("invalid p256dh key");
  }
  if (authSecret.length !== 16) {
    throw new Error("invalid auth secret");
  }
  if (plaintext.length > MAX_PAYLOAD_BYTES) {
    throw new Error("push payload too large");
  }

  let ecdh = options?.serverEcdh;
  if (!ecdh) {
    ecdh = NodeCrypto.createECDH("prime256v1");
    ecdh.generateKeys();
  }
  const serverPublicKey = ecdh.getPublicKey();
  const sharedSecret = ecdh.computeSecret(userPublicKey);
  const salt = options?.salt ?? NodeCrypto.randomBytes(16);
  const recordSize = options?.recordSize ?? 4096;

  // RFC 8291 Section 3.3: IKM = HKDF(salt=auth_secret, ikm=ecdh_secret, info="WebPush: info\0" || ua_pub || as_pub, L=32)
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0", "ascii"),
    userPublicKey,
    serverPublicKey,
  ]);
  const ikm = Buffer.from(NodeCrypto.hkdfSync("sha256", sharedSecret, authSecret, keyInfo, 32));

  // RFC 8291 Section 3.4 / RFC 8188 Section 2.2
  const cek = Buffer.from(
    NodeCrypto.hkdfSync(
      "sha256",
      ikm,
      salt,
      Buffer.from("Content-Encoding: aes128gcm\0", "ascii"),
      16,
    ),
  );
  const nonce = Buffer.from(
    NodeCrypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0", "ascii"), 12),
  );

  // RFC 8188 final record delimiter (0x02)
  const padded = Buffer.concat([plaintext, Buffer.from([0x02])]);
  const cipher = NodeCrypto.createCipheriv("aes-128-gcm", cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  // RFC 8188 content-coding header: salt(16) || rs(4 BE) || idlen(1) || keyid(65)
  const header = Buffer.alloc(16 + 4 + 1 + serverPublicKey.length);
  salt.copy(header, 0);
  header.writeUInt32BE(recordSize, 16);
  header[20] = serverPublicKey.length;
  serverPublicKey.copy(header, 21);

  return Buffer.concat([header, ciphertext]);
}

function parseSubscriptionInput(
  raw: Record<string, unknown>,
  device: string,
  allowEndpoint: (endpoint: string) => boolean,
): PushSubscriptionRecord | null {
  const endpoint = typeof raw.endpoint === "string" ? raw.endpoint.trim() : "";
  if (endpoint === "" || endpoint.length > 2048 || !allowEndpoint(endpoint)) return null;
  const keys = raw.keys;
  if (typeof keys !== "object" || keys === null || Array.isArray(keys)) return null;
  const p256dh =
    typeof (keys as Record<string, unknown>).p256dh === "string"
      ? ((keys as Record<string, unknown>).p256dh as string).trim()
      : "";
  const auth =
    typeof (keys as Record<string, unknown>).auth === "string"
      ? ((keys as Record<string, unknown>).auth as string).trim()
      : "";
  try {
    const pub = Buffer.from(p256dh, "base64url");
    const secret = Buffer.from(auth, "base64url");
    if (pub.length !== 65 || pub[0] !== 0x04 || secret.length !== 16) return null;
    // Validate that the public key sits on P-256 by running a throwaway ECDH check.
    const probe = NodeCrypto.createECDH("prime256v1");
    probe.generateKeys();
    probe.computeSecret(pub);
  } catch {
    return null;
  }
  const now = Date.now();
  return {
    endpoint,
    keys: { p256dh, auth },
    device: device.replace(/[^\x20-\x7e]/g, "").slice(0, 200),
    createdAt: now,
    updatedAt: now,
  };
}

function formatCardNotification(cards: readonly DeskCard[], totalOpen: number): PushPayload {
  const urgent = cards.some((card) => card.kind === "urgent");
  const lead = cards.find((card) => card.kind === "urgent") ?? cards[0]!;
  const prefix = lead.kind === "urgent" ? "Терміново: " : "";
  const title =
    cards.length === 1 ? `${prefix}${lead.threadTitle}` : `${prefix}Нові картки (${cards.length})`;
  const body =
    cards.length === 1
      ? totalOpen > 1
        ? `${lead.title.slice(0, 140)} · У черзі: ${totalOpen}`
        : lead.title.slice(0, 160)
      : `${lead.threadTitle}: ${lead.title.slice(0, 110)} · У черзі: ${totalOpen}`;
  return {
    title: title.slice(0, 100),
    body,
    count: totalOpen,
    tag: "optimus-cards",
    url: "/#cards",
    urgent,
  };
}

export interface OpenPushOptions {
  readonly fetchFn?: typeof fetch;
  readonly allowEndpoint?: (endpoint: string) => boolean;
  readonly subject?: string;
}

export function openPush(stateDir: string, bridge?: Bridge, options?: OpenPushOptions) {
  const file = NodePath.join(stateDir, "push.json");
  const lock = NodePath.join(stateDir, "push.lock");
  const fetchFn = options?.fetchFn ?? fetch;
  const allowEndpoint = options?.allowEndpoint ?? isAllowedPushEndpoint;
  const subject = options?.subject ?? DEFAULT_SUBJECT;

  const withLock = <T>(run: () => T): T => {
    NodeFS.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const pause = new Int32Array(new SharedArrayBuffer(4));
    for (let attempt = 0; ; attempt++) {
      try {
        NodeFS.closeSync(NodeFS.openSync(lock, "wx", 0o600));
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (attempt >= 100) NodeFS.rmSync(lock, { force: true });
        else Atomics.wait(pause, 0, 0, 10);
      }
    }
    try {
      return run();
    } finally {
      NodeFS.rmSync(lock, { force: true });
    }
  };

  const writeStore = (store: PushStoreFile) => {
    const tmp = `${file}.${process.pid}.new`;
    NodeFS.writeFileSync(tmp, JSON.stringify(store, null, 1), { mode: 0o600 });
    NodeFS.renameSync(tmp, file);
  };

  const loadStore = (): PushStoreFile => {
    try {
      const parsed = JSON.parse(NodeFS.readFileSync(file, "utf8")) as Partial<PushStoreFile>;
      if (
        parsed.vapid &&
        typeof parsed.vapid.publicKey === "string" &&
        parsed.vapid.jwk &&
        typeof parsed.vapid.jwk.d === "string"
      ) {
        return {
          vapid: parsed.vapid,
          subscriptions: Array.isArray(parsed.subscriptions) ? parsed.subscriptions : [],
        };
      }
    } catch (error) {
      if (!missing(error)) console.error("push.json unreadable, recreating:", brief(error));
    }
    const created: PushStoreFile = { vapid: generateVapidKeys(subject), subscriptions: [] };
    writeStore(created);
    return created;
  };

  let store = withLock(loadStore);

  const mutate = (update: (current: PushStoreFile) => PushStoreFile): PushStoreFile => {
    store = withLock(() => {
      const current = loadStore();
      const next = update(current);
      writeStore(next);
      return next;
    });
    return store;
  };

  const sendOne = async (
    sub: PushSubscriptionRecord,
    payload: PushPayload,
    ttlSeconds: number,
  ): Promise<"ok" | "gone" | "failed"> => {
    try {
      const body = encryptAes128Gcm(
        Buffer.from(JSON.stringify(payload), "utf8"),
        sub.keys.p256dh,
        sub.keys.auth,
      );
      const auth = createVapidAuthorization(store.vapid, sub.endpoint);
      const reply = await fetchFn(sub.endpoint, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
        headers: {
          Authorization: auth,
          "Content-Encoding": "aes128gcm",
          "Content-Type": "application/octet-stream",
          "Content-Length": String(body.length),
          TTL: String(ttlSeconds),
          Urgency: payload.urgent ? "high" : "normal",
          Topic: payload.tag.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || "optimus-cards",
        },
        body: new Uint8Array(body),
      });
      if (reply.status >= 200 && reply.status < 300) return "ok";
      if (reply.status === 404 || reply.status === 410) return "gone";
      console.error("web push rejected:", reply.status, new URL(sub.endpoint).host);
      return "failed";
    } catch (error) {
      console.error("web push failed:", brief(error));
      return "failed";
    }
  };

  const sendTo = async (
    targets: readonly PushSubscriptionRecord[],
    payload: PushPayload,
    ttlSeconds = 86_400,
  ): Promise<PushSendSummary> => {
    if (targets.length === 0) return { sent: 0, failed: 0, pruned: 0 };
    const results = await Promise.all(
      targets.map(async (sub) => ({
        endpoint: sub.endpoint,
        result: await sendOne(sub, payload, ttlSeconds),
      })),
    );
    const gone = new Set(results.filter((r) => r.result === "gone").map((r) => r.endpoint));
    if (gone.size > 0) {
      mutate((current) => ({
        ...current,
        subscriptions: current.subscriptions.filter((sub) => !gone.has(sub.endpoint)),
      }));
    }
    const sent = results.filter((r) => r.result === "ok").length;
    const failed = results.filter((r) => r.result === "failed").length;
    return {
      sent,
      failed,
      pruned: gone.size,
      ...(sent === 0 && failed > 0 ? { error: "Push-сервіс не прийняв сповіщення." } : {}),
    };
  };

  // Seed seen active card keys from the initial bridge snapshot so restarts never spam old cards.
  // Aside/snoozed cards are excluded so waking back to open notifies; keys of offline environments
  // are preserved so reconnecting never re-notifies already-seen cards.
  const seenKeys = new Map<string, string>();
  for (const card of bridge?.state().cards ?? []) {
    if (card.status !== "aside") seenKeys.set(card.key, card.environmentId);
  }
  const unsubscribeBridge = bridge
    ? bridge.subscribe((event) => {
        if (event.type !== "state") return;
        const currentCards = event.state.cards;
        const offlineEnvs = new Set(
          event.state.environments.filter((env) => !env.online).map((env) => env.id),
        );
        const newlyArrived = currentCards.filter(
          (card) => card.status !== "aside" && !seenKeys.has(card.key),
        );
        for (const [key, envId] of seenKeys) {
          if (!offlineEnvs.has(envId)) seenKeys.delete(key);
        }
        for (const card of currentCards) {
          if (card.status !== "aside") seenKeys.set(card.key, card.environmentId);
        }
        if (newlyArrived.length === 0 || store.subscriptions.length === 0) return;
        const payload = formatCardNotification(
          newlyArrived,
          currentCards.filter((card) => card.status !== "aside").length,
        );
        void sendTo(store.subscriptions, payload, 86_400);
      })
    : () => {};

  return {
    publicKey: () => store.vapid.publicKey,
    count: () => store.subscriptions.length,
    hasEndpoint: (endpoint: string) => store.subscriptions.some((sub) => sub.endpoint === endpoint),

    subscribe(
      raw: Record<string, unknown>,
      device: string,
    ): { ok: true; count: number } | { ok: false } {
      const record = parseSubscriptionInput(raw, device, allowEndpoint);
      if (record === null) return { ok: false };
      const next = mutate((current) => {
        const existing = current.subscriptions.find((sub) => sub.endpoint === record.endpoint);
        const updated: PushSubscriptionRecord = existing
          ? { ...record, createdAt: existing.createdAt }
          : record;
        const others = current.subscriptions.filter((sub) => sub.endpoint !== record.endpoint);
        return {
          ...current,
          subscriptions: [...others, updated].slice(-MAX_SUBSCRIPTIONS),
        };
      });
      return { ok: true, count: next.subscriptions.length };
    },

    unsubscribe(endpoint: unknown): { ok: true; count: number } {
      const target = typeof endpoint === "string" ? endpoint.trim() : "";
      if (target === "") return { ok: true, count: store.subscriptions.length };
      const next = mutate((current) => ({
        ...current,
        subscriptions: current.subscriptions.filter((sub) => sub.endpoint !== target),
      }));
      return { ok: true, count: next.subscriptions.length };
    },

    async sendTest(endpoint?: unknown): Promise<PushSendSummary> {
      const openCount = bridge
        ? bridge.state().cards.filter((card) => card.status !== "aside").length
        : 1;
      const targetEndpoint = typeof endpoint === "string" ? endpoint.trim() : "";
      const targets =
        targetEndpoint !== ""
          ? store.subscriptions.filter((sub) => sub.endpoint === targetEndpoint)
          : store.subscriptions;
      if (targets.length === 0) {
        return { sent: 0, failed: 0, pruned: 0, error: "Підписка для цього пристрою не знайдена." };
      }
      const payload: PushPayload = {
        title: "Optimus на зв'язку",
        body:
          openCount > 0
            ? `Сповіщення працюють · Карток у черзі: ${openCount}`
            : "Сповіщення працюють · Черга порожня",
        count: openCount,
        tag: "optimus-test",
        url: "/#cards",
      };
      return await sendTo(targets, payload, 300);
    },

    close() {
      unsubscribeBridge();
    },
  };
}
export type PushService = ReturnType<typeof openPush>;
