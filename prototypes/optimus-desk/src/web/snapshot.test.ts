/// <reference types="node" />
import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import type { ChatState, DeskState } from "../shared/protocol.ts";
import {
  clearBootstrapSnapshot,
  FLEET_SNAPSHOT_KEY,
  readBootstrapSnapshot,
  SNAPSHOT_KEY,
  SNAPSHOT_TTL_MS,
  writeBootstrapSnapshot,
} from "./snapshot.ts";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

const sampleState: DeskState = {
  environments: [{ id: "env-1", label: "cosmobox", online: true, problem: null }],
  cards: [
    {
      key: "env-1:t1:p1",
      environmentId: "env-1",
      environmentLabel: "cosmobox",
      threadId: "t1",
      threadTitle: "Test thread",
      label: "CosmOS",
      title: "Approve deploy?",
      kind: "decision",
      bucket: 2,
      createdAt: "2027-01-01T10:00:00Z",
      pageId: "p1",
      plain: null,
    },
  ],
  work: [
    {
      key: "env-1:w1",
      environmentId: "env-1",
      environmentLabel: "cosmobox",
      threadId: "w1",
      threadTitle: "Building",
      label: "CosmOS",
      model: "claude-opus-4-6",
      text: null,
      since: "2027-01-01T10:00:00Z",
      state: "running",
    },
  ],
  closedCardCount: 4,
};

const sampleChat: ChatState = {
  environmentId: "env-1",
  threadId: "optimus",
  running: true,
  activity: "Working",
  earlier: null,
  entries: [
    {
      id: "e1",
      from: "optimus",
      text: "Working…",
      at: "2027-01-01T10:00:00Z",
      streaming: true,
      pages: [],
    },
  ],
};

NodeTest.describe("optimus-desk bootstrap snapshot", () => {
  NodeTest.it(
    "round-trips valid state and chat while resetting stale running/streaming flags",
    () => {
      const store = memoryStorage();
      const now = 1_700_000_000_000;
      NodeAssert.equal(
        writeBootstrapSnapshot({ state: sampleState, chat: sampleChat }, store, now),
        true,
      );

      const read = readBootstrapSnapshot(store, now + 5_000);
      NodeAssert.ok(read);
      NodeAssert.equal(read.state?.cards.length, 1);
      NodeAssert.equal(read.state?.closedCardCount, 4);
      NodeAssert.equal(read.chat?.running, false);
      NodeAssert.equal(read.chat?.activity, null);
      NodeAssert.equal(read.chat?.entries[0]?.streaming, false);
    },
  );

  NodeTest.it("drops expired, corrupted, or malformed nested plain/chat snapshots safely", () => {
    const store = memoryStorage();
    const now = 1_700_000_000_000;
    writeBootstrapSnapshot({ state: sampleState }, store, now);
    NodeAssert.equal(readBootstrapSnapshot(store, now + SNAPSHOT_TTL_MS + 1), null);
    NodeAssert.equal(store.map.has(SNAPSHOT_KEY), false);

    store.setItem(SNAPSHOT_KEY, "{broken json");
    NodeAssert.equal(readBootstrapSnapshot(store, now), null);
    NodeAssert.equal(store.map.has(SNAPSHOT_KEY), false);

    // Card missing plain.questions must be rejected so PlainCard never throws on flatMap.
    store.setItem(
      SNAPSHOT_KEY,
      JSON.stringify({
        v: 1,
        savedAt: now,
        state: {
          ...sampleState,
          cards: [{ ...sampleState.cards[0], pageId: null, plain: { body: "Hi" } }],
        },
      }),
    );
    NodeAssert.equal(readBootstrapSnapshot(store, now), null);
    NodeAssert.equal(store.map.has(SNAPSHOT_KEY), false);

    // Card with non-string model must be rejected so DeskModelIcon never throws on toLowerCase().
    store.setItem(
      SNAPSHOT_KEY,
      JSON.stringify({
        v: 1,
        savedAt: now,
        state: {
          ...sampleState,
          cards: [{ ...sampleState.cards[0], model: 123 }],
        },
      }),
    );
    NodeAssert.equal(readBootstrapSnapshot(store, now), null);
    NodeAssert.equal(store.map.has(SNAPSHOT_KEY), false);

    // Card with malformed projectIcon must be rejected.
    store.setItem(
      SNAPSHOT_KEY,
      JSON.stringify({
        v: 1,
        savedAt: now,
        state: {
          ...sampleState,
          cards: [{ ...sampleState.cards[0], projectIcon: { kind: "lucide", name: 42 } }],
        },
      }),
    );
    NodeAssert.equal(readBootstrapSnapshot(store, now), null);
    NodeAssert.equal(store.map.has(SNAPSHOT_KEY), false);

    // Object values in card.summary / work.text / entry.name and invalid entry.at date must be rejected.
    for (const badPayload of [
      {
        v: 1,
        savedAt: now,
        state: { ...sampleState, cards: [{ ...sampleState.cards[0], summary: { bad: true } }] },
      },
      {
        v: 1,
        savedAt: now,
        state: { ...sampleState, work: [{ ...sampleState.work[0], text: { bad: true } }] },
      },
      {
        v: 1,
        savedAt: now,
        chat: { ...sampleChat, entries: [{ ...sampleChat.entries[0], name: { bad: true } }] },
      },
      {
        v: 1,
        savedAt: now,
        chat: { ...sampleChat, entries: [{ ...sampleChat.entries[0], at: "not-a-date" }] },
      },
    ]) {
      store.setItem(SNAPSHOT_KEY, JSON.stringify(badPayload));
      NodeAssert.equal(readBootstrapSnapshot(store, now), null);
      NodeAssert.equal(store.map.has(SNAPSHOT_KEY), false);
    }
  });

  NodeTest.it("never throws when global localStorage getter raises SecurityError", () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError: storage denied");
      },
    });
    try {
      NodeAssert.equal(readBootstrapSnapshot(), null);
      NodeAssert.equal(writeBootstrapSnapshot({ state: sampleState }), false);
      NodeAssert.doesNotThrow(() => clearBootstrapSnapshot());
    } finally {
      if (original) Object.defineProperty(globalThis, "localStorage", original);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  NodeTest.it("clears both desk and fleet snapshots on auth revocation", () => {
    const store = memoryStorage();
    store.setItem(SNAPSHOT_KEY, "1");
    store.setItem(FLEET_SNAPSHOT_KEY, "2");
    clearBootstrapSnapshot(store);
    NodeAssert.equal(store.map.has(SNAPSHOT_KEY), false);
    NodeAssert.equal(store.map.has(FLEET_SNAPSHOT_KEY), false);
  });
});
