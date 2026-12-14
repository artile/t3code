import { describe, expect, it } from "vite-plus/test";

import { operatorInputMessage, publicKeyHex, signOperatorInput } from "./sparkSignature";

const claim = {
  kind: "note" as const,
  actorId: "founder-tao",
  t3User: "tao",
  t3ThreadId: "t3-thread-1",
  itemId: "item-1",
  at: 1797156000000,
  text: "Call Mark before Friday",
};

describe("operator input signature", () => {
  it("signs the canonical claim bytes of the spec", async () => {
    const text = new TextDecoder().decode(await operatorInputMessage(claim));
    expect(text).toBe(
      '{"actorId":"founder-tao","at":1797156000000,"context":"cosmos.t3-operator-input.v1",' +
        '"itemId":"item-1","kind":"note","t3ThreadId":"t3-thread-1","t3User":"tao",' +
        '"textHash":"98196be8fc3ab792fecd02027cd6eb0ad442b330a0d45203f1acc2c8f2765ae7"}',
    );
    const interrupt = new TextDecoder().decode(
      await operatorInputMessage({ ...claim, kind: "interrupt", text: undefined }),
    );
    expect(interrupt.endsWith('"t3User":"tao","textHash":null}')).toBe(true);
  });

  it("gives a signature the public key verifies", async () => {
    const keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, false, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const signature = await signOperatorInput(keys.privateKey, claim);
    expect(signature).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    const bytes = Uint8Array.from(atob(signature), (char) => char.charCodeAt(0));
    expect(
      await crypto.subtle.verify(
        { name: "Ed25519" },
        keys.publicKey,
        bytes,
        await operatorInputMessage(claim),
      ),
    ).toBe(true);
  });

  it("gives the public key as lowercase hex of its 32 raw bytes", async () => {
    const keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const hex = await publicKeyHex(keys.publicKey);
    expect(hex).toMatch(/^[0-9a-f]{64}$/);
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey));
    expect(Uint8Array.from(hex.match(/../g)!, (pair) => Number.parseInt(pair, 16))).toEqual(raw);
  });
});
