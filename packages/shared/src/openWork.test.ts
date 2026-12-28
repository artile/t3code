import type { CosmosOpenWorkItem } from "@t3tools/contracts/cosmosConsole";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  applyOpenWork,
  isWorkReport,
  nextOpenWorkStep,
  type OpenWorkFacts,
  QUIET_LIMIT_MS,
  STOPPED_GRACE_MS,
  WAKE_LIMIT_MS,
} from "./openWork.ts";

const T0 = Date.parse("2026-12-29T10:00:00.000Z");
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const asked = (ms: number, askId: string, ownTurn = true) =>
  ({
    type: "asked",
    target: { threadId: "w", title: "Worker" },
    askId,
    at: iso(ms),
    ownTurn,
  }) as const;
const item = (over: Partial<CosmosOpenWorkItem> = {}): CosmosOpenWorkItem => ({
  threadId: "w",
  title: "Worker",
  askedAt: iso(T0),
  lastAskedAt: iso(T0),
  lastAskId: "m1",
  asks: 1,
  ...over,
});
const facts = (
  over: Partial<Omit<OpenWorkFacts, "sender">> & { sender?: Partial<OpenWorkFacts["sender"]> } = {},
): OpenWorkFacts => ({
  worker: { type: "stopped", since: T0 + 1_000 },
  reports: [],
  launchNotice: { pending: false, deliveredAt: null },
  ...over,
  sender: {
    busy: false,
    lastTurnEndedAt: T0,
    touchedAt: null,
    droppedAt: null,
    ...over.sender,
  },
});
const LATER = T0 + 24 * 60 * 60_000;

describe("open work", () => {
  it("never leaves the list while nobody answered or dealt with it", () => {
    const woken = item({ wokenAt: iso(T0 + 1), wokenFor: "stopped" });
    const silent = { ...woken, silentAt: iso(T0 + 2) };
    for (const work of [item(), woken, silent, item({ asks: 2 })])
      for (const worker of [
        { type: "stopped", since: 0 },
        { type: "asks" },
        { type: "unreachable" },
        { type: "working", activeAt: T0 },
      ] as const)
        for (const reports of work.asks === 2 ? [[], [T0 + 5]] : [[]])
          for (const busy of [true, false])
            expect(
              nextOpenWorkStep(work, facts({ worker, reports, sender: { busy } }), LATER).type,
            ).not.toBe("close");
  });

  it("closes with a report, once the worker has stopped", () => {
    const reports = [T0 + 5_000];
    const working = { type: "working", activeAt: T0 } as const;
    expect(nextOpenWorkStep(item(), facts({ reports }), T0 + 6_000).type).toBe("close");
    expect(nextOpenWorkStep(item(), facts({ reports, worker: working }), T0 + 6_000).type).toBe(
      "wait",
    );
    // A report from before the newest message says nothing about it.
    const askedAgain = item({ lastAskedAt: iso(T0 + 9_000), asks: 2 });
    expect(nextOpenWorkStep(askedAgain, facts({ reports }), LATER)).toEqual({
      type: "wake",
      reason: "stopped",
    });
  });

  it("wakes the sender when the worker stopped, hung, missed its time or went away", () => {
    const step = (work: CosmosOpenWorkItem, worker: OpenWorkFacts["worker"], now: number) =>
      nextOpenWorkStep(work, facts({ worker }), now);
    const stopped = { type: "stopped", since: T0 } as const;
    expect(step(item(), stopped, T0 + STOPPED_GRACE_MS - 1).type).toBe("wait");
    expect(step(item(), stopped, T0 + STOPPED_GRACE_MS)).toEqual({
      type: "wake",
      reason: "stopped",
    });
    const working = { type: "working", activeAt: T0 } as const;
    expect(step(item(), working, T0 + QUIET_LIMIT_MS - 1).type).toBe("wait");
    expect(step(item(), working, T0 + QUIET_LIMIT_MS)).toEqual({ type: "wake", reason: "late" });
    expect(step(item({ dueAt: iso(T0 + 60_000) }), working, T0 + 60_000)).toEqual({
      type: "wake",
      reason: "late",
    });
    expect(step(item(), { type: "unreachable" }, T0 + QUIET_LIMIT_MS)).toEqual({
      type: "wake",
      reason: "unreachable",
    });
  });

  it("goes to the reader only when the woken sender did nothing about it", () => {
    const wokenAt = T0 + 600_000;
    const woken = item({ wokenAt: iso(wokenAt), wokenFor: "stopped" });
    const step = (sender: Partial<OpenWorkFacts["sender"]>, now: number, work = woken) =>
      nextOpenWorkStep(work, facts({ sender }), now).type;
    expect(step({ busy: true }, LATER)).toBe("wait");
    expect(step({ touchedAt: wokenAt + 1 }, wokenAt + 2)).toBe("close");
    expect(step({ lastTurnEndedAt: wokenAt + 1 }, wokenAt + 2)).toBe("tell-reader");
    // It never got a turn, such as at a usage limit.
    expect(step({}, wokenAt + WAKE_LIMIT_MS - 1)).toBe("wait");
    expect(step({}, wokenAt + WAKE_LIMIT_MS)).toBe("tell-reader");
    const silent = { ...woken, silentAt: iso(wokenAt + 10) };
    expect(step({ droppedAt: wokenAt + 20 }, LATER, silent)).toBe("close");
    // A look at late work gives it more time, and does not end it.
    expect(step({ touchedAt: wokenAt + 1 }, LATER, { ...woken, wokenFor: "late" })).toBe("extend");
  });

  it("takes T3's notice of an ended launch for the wake", () => {
    const pending = facts({ launchNotice: { pending: true, deliveredAt: null } });
    expect(nextOpenWorkStep(item(), pending, LATER).type).toBe("wait");
    const deliveredAt = T0 + 7_000;
    expect(
      nextOpenWorkStep(item(), facts({ launchNotice: { pending: false, deliveredAt } }), LATER),
    ).toEqual({ type: "woken", at: deliveredAt });
  });

  it("keeps an item that a newer message opened again, and starts its wake anew", () => {
    let ledger = applyOpenWork(undefined, asked(T0, "m1"));
    ledger = applyOpenWork(ledger, {
      type: "woke",
      key: ":w",
      askId: "m1",
      at: iso(T0 + 1),
      reason: "stopped",
    });
    ledger = applyOpenWork(ledger, asked(T0 + 2, "m2"));
    ledger = applyOpenWork(ledger, asked(T0 + 3, "m3", false));
    expect(ledger.items).toEqual([item({ lastAskedAt: iso(T0 + 3), lastAskId: "m3", asks: 2 })]);
    const stale = { type: "closed", key: ":w", askId: "m2", at: iso(T0 + 4) } as const;
    expect(applyOpenWork(ledger, stale)).toBe(ledger);
    const closed = applyOpenWork(ledger, { ...stale, askId: "m3" });
    expect(closed).toEqual({ items: [], workers: [":w"], clearedAt: iso(T0 + 4) });
    // The same message is heard again after a restart.
    expect(applyOpenWork(ledger, asked(T0 + 3, "m3", false))).toBe(ledger);
  });

  it("knows a report from a message of the reader or of who gave the work", () => {
    const workers = new Set([":w", "env:r"]);
    const from = (message: object) =>
      isWorkReport(
        { createdBy: "agent", ...message } as Parameters<typeof isWorkReport>[0],
        workers,
      );
    expect(from({ senderThreadId: "w" })).toBe(true);
    expect(from({ linkedSender: { environmentId: "env", threadId: "r" } })).toBe(true);
    expect(from({ notification: { source: { kind: "system", launchedThreadId: "x" } } })).toBe(
      true,
    );
    expect(from({ senderThreadId: "boss" })).toBe(false);
    expect(from({ createdBy: "user", senderThreadId: "w" })).toBe(false);
  });
});
