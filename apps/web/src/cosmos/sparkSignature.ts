/**
 * Fork: the operator's Spark key in this browser and the operator input signature (COSM-562).
 * `canonicalJson`, `sha256Hex` and `operatorInputMessage` copy CosmOS `packages/spark`
 * (`decision.ts`, `operator-input.ts`) exactly: Boxer rebuilds the same bytes to check them.
 */
import { T3_OPERATOR_INPUT_CONTEXT, HQ_READ_CONTEXT } from "@t3tools/contracts";

/** One operator input in a CosmOS T3 thread, as the operator signs it. */
export interface T3OperatorInputClaim {
  readonly kind: "note" | "interrupt";
  readonly actorId: string;
  readonly t3User: string;
  readonly t3ThreadId: string;
  readonly itemId: string;
  readonly at: number;
  readonly text?: string | undefined;
}

export const canonicalJson = (value: unknown): string => {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value))
    return `[${value.map((item) => (item === undefined ? "null" : canonicalJson(item))).join(",")}]`;
  const entries = Object.entries(value)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
};

const encoder = new TextEncoder();

export const sha256Hex = async (text: string): Promise<string> => {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
};

/** The bytes the Spark key signs: every field of the claim, with the SHA-256 of the note text. */
export const operatorInputMessage = async (
  claim: T3OperatorInputClaim,
): Promise<Uint8Array<ArrayBuffer>> =>
  encoder.encode(
    canonicalJson({
      context: T3_OPERATOR_INPUT_CONTEXT,
      kind: claim.kind,
      actorId: claim.actorId,
      t3User: claim.t3User,
      t3ThreadId: claim.t3ThreadId,
      itemId: claim.itemId,
      at: claim.at,
      textHash: claim.kind === "note" ? await sha256Hex(claim.text ?? "") : null,
    }),
  );

const toBase64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));

/** Ed25519 over the claim's bytes, as canonical base64 with `=` padding. */
export const signOperatorInput = async (
  privateKey: CryptoKey,
  claim: T3OperatorInputClaim,
): Promise<string> =>
  toBase64(
    new Uint8Array(
      await crypto.subtle.sign({ name: "Ed25519" }, privateKey, await operatorInputMessage(claim)),
    ),
  );

/**
 * One signed read of HQ (COSM-673): copies CosmOS `packages/spark/src/hq-read.ts`, whose bytes HQ
 * rebuilds to check the signature.
 */
export interface HqReadClaim {
  readonly actorId: string;
  readonly method: string;
  /** The path with its query, exactly as sent. */
  readonly path: string;
  readonly at: number;
}

export const hqReadMessage = (claim: HqReadClaim): Uint8Array<ArrayBuffer> =>
  encoder.encode(
    canonicalJson({
      context: HQ_READ_CONTEXT,
      actorId: claim.actorId,
      method: claim.method.toUpperCase(),
      path: claim.path,
      at: claim.at,
    }),
  );

/** The three headers of a signed HQ read. */
export const hqReadHeaders = async (
  privateKey: CryptoKey,
  claim: HqReadClaim,
): Promise<Record<string, string>> => ({
  "Cosmos-Spark-Actor": claim.actorId,
  "Cosmos-Spark-At": String(claim.at),
  "Cosmos-Spark-Signature": toBase64(
    new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, privateKey, hqReadMessage(claim))),
  ),
});

const DATABASE = "t3code-cosmos-spark";
const STORE = "keys";

function openKeyStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function keyStoreRequest<T>(
  database: IDBDatabase,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = run(database.transaction(STORE, mode).objectStore(STORE));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

let keyPair: Promise<CryptoKeyPair> | null = null;

/**
 * The Spark key of this browser origin, made on first use. The private key never leaves
 * WebCrypto (`extractable: false`); IndexedDB keeps the key objects themselves.
 */
export function sparkKeyPair(): Promise<CryptoKeyPair> {
  keyPair ??= (async () => {
    const database = await openKeyStore();
    try {
      const stored = await keyStoreRequest<CryptoKeyPair | undefined>(
        database,
        "readonly",
        (store) => store.get("operator"),
      );
      if (stored !== undefined) return stored;
      const created = (await crypto.subtle.generateKey({ name: "Ed25519" }, false, [
        "sign",
        "verify",
      ])) as CryptoKeyPair;
      await keyStoreRequest(database, "readwrite", (store) => store.put(created, "operator"));
      return created;
    } finally {
      database.close();
    }
  })();
  keyPair.catch(() => {
    keyPair = null;
  });
  return keyPair;
}

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/** The raw 32-byte Ed25519 public key as lowercase hex, as HQ's `BindActorPublicKey` takes it. */
export async function publicKeyHex(publicKey: CryptoKey): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.exportKey("raw", publicKey)));
}

/** This browser's Spark public key, for `BindActorPublicKey` in HQ. */
export async function sparkPublicKeyHex(): Promise<string> {
  return publicKeyHex((await sparkKeyPair()).publicKey);
}
