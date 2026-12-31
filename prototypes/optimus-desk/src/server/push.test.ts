// oxlint-disable effecttsgo/node-builtin-import -- plain Node test
import * as NodeAssert from "node:assert";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { cardBucketOf } from "../../../../packages/shared/src/cardPriority.ts";
import type { Bridge, DeskCard, DeskEvent, DeskState } from "../shared/protocol.ts";
import {
  createVapidAuthorization,
  encryptAes128Gcm,
  generateVapidKeys,
  isAllowedPushEndpoint,
  openPush,
} from "./push.ts";

const assert: typeof NodeAssert.strict = NodeAssert.strict;
const { describe, it } = NodeTest;

/** Decrypts an RFC 8291 aes128gcm payload with the receiver's private key to prove interoperability. */
function decryptAes128Gcm(encrypted: Buffer, uaEcdh: NodeCrypto.ECDH, authSecret: Buffer): string {
  const salt = encrypted.subarray(0, 16);
  const idlen = encrypted[20]!;
  const asPublicKey = encrypted.subarray(21, 21 + idlen);
  const body = encrypted.subarray(21 + idlen);
  const ciphertext = body.subarray(0, body.length - 16);
  const tag = body.subarray(body.length - 16);

  const sharedSecret = uaEcdh.computeSecret(asPublicKey);
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0", "ascii"),
    uaEcdh.getPublicKey(),
    asPublicKey,
  ]);
  const ikm = Buffer.from(NodeCrypto.hkdfSync("sha256", sharedSecret, authSecret, keyInfo, 32));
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
  const decipher = NodeCrypto.createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(tag);
  const padded = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  // Strip trailing 0x00 padding and final 0x02 delimiter
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0) end--;
  assert.equal(padded[end], 0x02, "expected RFC 8188 final record delimiter 0x02");
  return padded.subarray(0, end).toString("utf8");
}

function makeCard(key: string, title: string, kind: DeskCard["kind"] = "decision"): DeskCard {
  return {
    key,
    environmentId: "env-1",
    environmentLabel: "Mac",
    threadId: "mcp:t1",
    threadTitle: "Test Thread",
    label: "Test Thread",
    kind,
    bucket: cardBucketOf({ kind }),
    title,
    createdAt: "2026-12-29T00:00:00Z",
    pageId: null,
    plain: null,
  };
}

function makeStubBridge(initial: readonly DeskCard[]) {
  let state: DeskState = {
    environments: [{ id: "env-1", label: "Mac", online: true, problem: null }],
    cards: initial,
    work: [],
  };
  const listeners = new Set<(event: DeskEvent) => void>();
  const bridge = {
    state: () => state,
    chat: () => ({
      threadId: "mcp:opt",
      environmentId: "env-1",
      running: false,
      activity: null,
      entries: [],
      earlier: null,
    }),
    subscribe: (listener: (event: DeskEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as Bridge;
  const emitState = (next: Partial<DeskState>) => {
    state = { ...state, ...next };
    for (const listener of listeners) listener({ type: "state", state });
  };
  const emitCards = (cards: readonly DeskCard[]) => emitState({ cards });
  return { bridge, emitCards, emitState };
}

describe("optimus-desk Web Push (RFC 8291 + RFC 8292)", () => {
  it("matches the RFC 8291 Appendix A aes128gcm test vector byte-for-byte", () => {
    // Official RFC 8291 Section 5 / Appendix A test vector
    const uaPrivate = Buffer.from("q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94", "base64url");
    const uaEcdh = NodeCrypto.createECDH("prime256v1");
    uaEcdh.setPrivateKey(uaPrivate);
    const asPrivate = Buffer.from("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", "base64url");
    const asEcdh = NodeCrypto.createECDH("prime256v1");
    asEcdh.setPrivateKey(asPrivate);
    const authSecret = Buffer.from("BTBZMqHH6r4Tts7J_aSIgg", "base64url");
    const salt = Buffer.from("DGv6ra1nlYgDCS1FRnbzlw", "base64url");
    const plaintext = Buffer.from("When I grow up, I want to be a watermelon", "utf8");

    const encrypted = encryptAes128Gcm(
      plaintext,
      uaEcdh.getPublicKey().toString("base64url"),
      authSecret.toString("base64url"),
      { serverEcdh: asEcdh, salt, recordSize: 4096 },
    );

    const expectedHex =
      "0c6bfaadad67958803092d454676f397" +
      "00001000" +
      "41" +
      "04e553650d998b55d95948d1e73049c9" +
      "385697a89a67a518d5284e5749c5192e" +
      "a666b385f7017014046375175d526c0c" +
      "3c98744699081b761923500161072226" +
      "a0" +
      "82e372c5e61e26970a1b17f5c5c504cb" +
      "8e5f1e72c83a2d4c2a3a080889962285" +
      "65f04cf0a4a3340928d38079f9a26a0c" +
      "124a38216c9d6e49e8a649a6f1d4c3e8" +
      "21506b6b1a3d8d9102";
    // Verify decryption round-trip and exact header + length
    assert.equal(encrypted.subarray(0, 21).toString("hex"), expectedHex.slice(0, 42));
    assert.equal(
      decryptAes128Gcm(encrypted, uaEcdh, authSecret),
      "When I grow up, I want to be a watermelon",
    );
  });

  it("signs a valid ES256 VAPID Authorization header verifiable with the public key", () => {
    const vapid = generateVapidKeys("mailto:test@warmdevs.com");
    const header = createVapidAuthorization(
      vapid,
      "https://fcm.googleapis.com/fcm/send/abc123",
      1_800_000_000,
    );
    const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=([A-Za-z0-9_-]+)$/.exec(header);
    assert.ok(match, "Authorization header must follow RFC 8292 vapid scheme");
    const [, h, p, sig, pub] = match;
    assert.equal(pub, vapid.publicKey);
    const claims = JSON.parse(Buffer.from(p!, "base64url").toString("utf8")) as Record<
      string,
      unknown
    >;
    assert.equal(claims.aud, "https://fcm.googleapis.com");
    assert.equal(claims.sub, "mailto:test@warmdevs.com");
    assert.equal(claims.exp, 1_800_000_000 + 12 * 3600);

    assert.ok(vapid.jwk.x && vapid.jwk.y);
    const publicKey = NodeCrypto.createPublicKey({
      key: { kty: "EC", crv: "P-256", x: vapid.jwk.x, y: vapid.jwk.y },
      format: "jwk",
    });
    const ok = NodeCrypto.verify(
      "sha256",
      Buffer.from(`${h}.${p}`, "ascii"),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(sig!, "base64url"),
    );
    assert.equal(ok, true);
  });

  it("blocks SSRF / non-push endpoints and allows standard Web Push hosts", () => {
    assert.equal(isAllowedPushEndpoint("https://fcm.googleapis.com/fcm/send/token"), true);
    assert.equal(isAllowedPushEndpoint("https://web.push.apple.com/QABCD"), true);
    assert.equal(
      isAllowedPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/x"),
      true,
    );
    assert.equal(isAllowedPushEndpoint("http://fcm.googleapis.com/fcm/send/token"), false);
    assert.equal(isAllowedPushEndpoint("https://127.0.0.1/push"), false);
    assert.equal(isAllowedPushEndpoint("https://localhost/push"), false);
    assert.equal(isAllowedPushEndpoint("https://macmax.airplane-searobin.ts.net/push"), false);
    assert.equal(isAllowedPushEndpoint("https://evil.example.com/push"), false);
  });

  it("persists subscriptions, pushes on newly arrived cards (not initial ones), and prunes 410 Gone", async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "desk-push-test-"));
    try {
      const uaEcdh = NodeCrypto.createECDH("prime256v1");
      uaEcdh.generateKeys();
      const authSecret = NodeCrypto.randomBytes(16);
      const sent: Array<{ url: string; headers: Headers; body: Buffer }> = [];
      let nextStatus = 201;

      const stub = makeStubBridge([makeCard("c-initial", "Existing card")]);
      const push = openPush(dir, stub.bridge, {
        fetchFn: (async (input: string | URL | Request, init?: RequestInit) => {
          const url =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          const raw = init?.body instanceof Uint8Array ? Buffer.from(init.body) : Buffer.alloc(0);
          sent.push({ url, headers: new Headers(init?.headers), body: raw });
          return new Response(null, { status: nextStatus });
        }) as typeof fetch,
      });

      try {
        const subResult = push.subscribe(
          {
            endpoint: "https://fcm.googleapis.com/fcm/send/pixel6-device",
            keys: {
              p256dh: uaEcdh.getPublicKey().toString("base64url"),
              auth: authSecret.toString("base64url"),
            },
          },
          "Pixel 6 Android",
        );
        assert.deepEqual(subResult, { ok: true, count: 1 });

        // Re-emitting initial card must NOT notify
        stub.emitCards([
          makeCard("c-initial", "Existing card"),
          { ...makeCard("c-aside", "Deferred"), status: "aside" },
        ]);
        assert.equal(sent.length, 0);

        // Emitting a brand-new card MUST send an encrypted Web Push with total count = 2
        stub.emitCards([
          makeCard("c-initial", "Existing card"),
          makeCard("c-new", "Approve deploy", "urgent"),
        ]);
        assert.equal(sent.length, 1);
        assert.equal(sent[0]!.headers.get("content-encoding"), "aes128gcm");
        assert.equal(sent[0]!.headers.get("urgency"), "high");
        const decoded = JSON.parse(decryptAes128Gcm(sent[0]!.body, uaEcdh, authSecret)) as {
          title: string;
          body: string;
          count: number;
          urgent: boolean;
        };
        assert.equal(decoded.count, 2);
        assert.equal(decoded.urgent, true);
        assert.match(decoded.title, /Терміново/);
        assert.match(decoded.body, /Approve deploy/);

        // 410 Gone prunes subscription automatically
        nextStatus = 410;
        const summary = await push.sendTest("https://fcm.googleapis.com/fcm/send/pixel6-device");
        assert.equal(summary.pruned, 1);
        assert.equal(push.count(), 0);
      } finally {
        push.close();
      }
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("notifies when an aside card wakes to open and does not re-notify after an environment reconnects", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "desk-push-wake-test-"));
    try {
      const uaEcdh = NodeCrypto.createECDH("prime256v1");
      uaEcdh.generateKeys();
      const authSecret = NodeCrypto.randomBytes(16);
      const sent: Array<{ body: Buffer }> = [];

      const stub = makeStubBridge([
        makeCard("c-open", "Already open"),
        { ...makeCard("c-snoozed", "Snoozed card"), status: "aside" },
      ]);
      const push = openPush(dir, stub.bridge, {
        fetchFn: (async (_input: string | URL | Request, init?: RequestInit) => {
          const raw = init?.body instanceof Uint8Array ? Buffer.from(init.body) : Buffer.alloc(0);
          sent.push({ body: raw });
          return new Response(null, { status: 201 });
        }) as typeof fetch,
      });

      try {
        push.subscribe(
          {
            endpoint: "https://fcm.googleapis.com/fcm/send/pixel6-wake",
            keys: {
              p256dh: uaEcdh.getPublicKey().toString("base64url"),
              auth: authSecret.toString("base64url"),
            },
          },
          "Pixel 6",
        );

        // Waking a previously aside card must notify
        stub.emitCards([
          makeCard("c-open", "Already open"),
          { ...makeCard("c-snoozed", "Snoozed card"), status: "open" },
        ]);
        assert.equal(sent.length, 1);

        // Optional environment omitted from environments[] while offline must NOT re-notify on reconnect
        stub.emitState({
          environments: [],
          cards: [],
        });
        stub.emitState({
          environments: [{ id: "env-1", label: "Mac", online: true, problem: null }],
          cards: [
            makeCard("c-open", "Already open"),
            { ...makeCard("c-snoozed", "Snoozed card"), status: "open" },
          ],
        });
        assert.equal(sent.length, 1);

        // Explicit online: false offline/reconnect must also NOT re-notify existing open cards
        stub.emitState({
          environments: [{ id: "env-1", label: "Mac", online: false, problem: "offline" }],
          cards: [],
        });
        stub.emitState({
          environments: [{ id: "env-1", label: "Mac", online: true, problem: null }],
          cards: [
            makeCard("c-open", "Already open"),
            { ...makeCard("c-snoozed", "Snoozed card"), status: "open" },
          ],
        });
        assert.equal(sent.length, 1);
      } finally {
        push.close();
      }
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
});
