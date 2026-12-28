import type { CosmosOpenWorkItem } from "@t3tools/contracts/cosmosConsole";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  applyOpenWork,
  isQuietReportTurn,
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
type Sender = OpenWorkFacts["sender"];
const facts = (
  over: Partial<Omit<OpenWorkFacts, "sender">> & { sender?: Partial<Sender> } = {},
): OpenWorkFacts => ({
  worker: { type: "stopped", since: T0 + 1_000, completed: true },
  reports: [],
  turnStartedAt: T0,
  launchNotice: { pending: false, deliveredAt: null },
  ...over,
  sender: {
    busy: false,
    completedAt: T0,
    lastTurnEndedAt: T0,
    movedOnAt: null,
    readAt: null,
    droppedAt: null,
    ...over.sender,
  },
});
const LATER = T0 + 24 * 60 * 60_000;
const working = { type: "working", activeAt: T0 } as const;
const stopped = { type: "stopped", since: T0, completed: true } as const;

describe("open work", () => {
  it("never leaves the list while nobody answered or dealt with it", () => {
    const woken = item({ wokenAt: iso(T0 + 1), wokenFor: "stopped" });
    const silent = { ...woken, silentAt: iso(T0 + 2) };
    for (const work of [item(), woken, silent, item({ asks: 2 })])
      for (const worker of [stopped, working, { type: "asks" }, { type: "unreachable" }] as const)
        for (const reports of work.asks === 2 ? [[], [T0 + 5]] : [[]])
          for (const sender of [
            { busy: true, readAt: T0 + 9, movedOnAt: T0 + 9 },
            { completedAt: null, readAt: T0 + 9, movedOnAt: T0 + 9, lastTurnEndedAt: T0 + 10 },
            { lastTurnEndedAt: T0 + 10, completedAt: T0 + 10 },
            {},
          ])
            expect(nextOpenWorkStep(work, facts({ worker, reports, sender }), LATER).type).not.toBe(
              "close",
            );
  });

  it("closes with a report, once the worker has stopped", () => {
    const reports = [T0 + 5_000];
    const step = (work: CosmosOpenWorkItem, over: Parameters<typeof facts>[0]) =>
      nextOpenWorkStep(work, facts({ reports, ...over }), LATER);
    expect(step(item(), {})).toEqual({ type: "close", by: "report" });
    // It reported and goes on for a day: that is no late report.
    expect(step(item(), { worker: working }).type).toBe("wait");
    const wake = { type: "wake", reason: "stopped" };
    // A report from before the newest message, or before its turn, says nothing about it.
    expect(step(item({ lastAskedAt: iso(T0 + 9_000) }), {})).toEqual(wake);
    expect(step(item({ asks: 2 }), { reports: [T0 + 1, T0 + 2], turnStartedAt: T0 + 3 })).toEqual(
      wake,
    );
  });

  it("wakes the sender when the worker stopped, hung, missed its time or went away", () => {
    const step = (work: CosmosOpenWorkItem, worker: OpenWorkFacts["worker"], now: number) =>
      nextOpenWorkStep(work, facts({ worker }), now);
    const late = { type: "wake", reason: "late" };
    expect(step(item(), stopped, T0 + STOPPED_GRACE_MS - 1).type).toBe("wait");
    expect(step(item(), stopped, T0 + STOPPED_GRACE_MS)).toEqual({
      type: "wake",
      reason: "stopped",
    });
    expect(step(item(), working, T0 + QUIET_LIMIT_MS - 1).type).toBe("wait");
    expect(step(item(), working, T0 + QUIET_LIMIT_MS)).toEqual(late);
    const due = item({ dueAt: iso(T0 + 60_000) });
    expect(step(due, working, T0 + 60_000)).toEqual(late);
    expect(step(due, { type: "asks" }, T0 + 60_000)).toEqual(late);
    // After a look at late work it has its new time, however long it has been quiet.
    expect(step(item({ dueAt: iso(LATER) }), working, LATER - 1).type).toBe("wait");
    expect(step(item(), { type: "unreachable" }, T0 + QUIET_LIMIT_MS)).toEqual({
      type: "wake",
      reason: "unreachable",
    });
  });

  it("goes to the reader only when the woken sender did nothing about it", () => {
    const wokenAt = T0 + 600_000;
    const woken = item({ wokenAt: iso(wokenAt), wokenFor: "stopped" });
    const ended = { completedAt: wokenAt + 5, lastTurnEndedAt: wokenAt + 5 };
    const step = (
      sender: Partial<Sender>,
      now: number,
      work = woken,
      worker: OpenWorkFacts["worker"] = stopped,
    ) => nextOpenWorkStep(work, facts({ sender, worker }), now);
    const readAt = wokenAt + 1;
    expect(step({ busy: true, readAt }, LATER).type).toBe("wait");
    expect(step({ ...ended, readAt }, wokenAt + 6)).toEqual({ type: "close", by: "reading" });
    expect(step({ ...ended, movedOnAt: readAt }, wokenAt + 6)).toEqual({
      type: "close",
      by: "sender",
    });
    expect(step(ended, wokenAt + 6).type).toBe("tell-reader");
    // A turn that failed did not deal with it, and a look does not mend work that failed.
    expect(step({ readAt, lastTurnEndedAt: wokenAt + 5 }, wokenAt + 6).type).toBe("tell-reader");
    expect(
      step({ ...ended, readAt }, wokenAt + 6, woken, { ...stopped, completed: false }).type,
    ).toBe("tell-reader");
    // It never got a turn, such as at a usage limit.
    expect(step({}, wokenAt + WAKE_LIMIT_MS - 1).type).toBe("wait");
    expect(step({}, wokenAt + WAKE_LIMIT_MS).type).toBe("tell-reader");
    const silent = { ...woken, silentAt: iso(wokenAt + 10) };
    expect(step({ droppedAt: wokenAt + 20 }, LATER, silent)).toEqual({
      type: "close",
      by: "reader",
    });
    // A look at late work gives it more time, and does not end it.
    const late = { ...woken, wokenFor: "late" } as const;
    expect(step({ ...ended, readAt }, LATER, late, working).type).toBe("extend");
  });

  it("takes T3's notice of the ended turn for the wake, and no notice of an earlier turn", () => {
    const step = (launchNotice: OpenWorkFacts["launchNotice"], since = T0) =>
      nextOpenWorkStep(item(), facts({ launchNotice, worker: { ...stopped, since } }), LATER);
    expect(step({ pending: true, deliveredAt: null }).type).toBe("wait");
    const deliveredAt = T0 + 7_000;
    expect(step({ pending: false, deliveredAt })).toEqual({ type: "woken", at: deliveredAt });
    expect(step({ pending: false, deliveredAt }, deliveredAt + 1)).toEqual({
      type: "wake",
      reason: "stopped",
    });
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
    const before = { lastAskedAt: iso(T0 + 2), lastAskId: "m2", asks: 2 };
    expect(ledger.items).toEqual([
      item({ lastAskedAt: iso(T0 + 3), lastAskId: "m3", asks: 2, before }),
    ]);
    const stale = { type: "closed", key: ":w", askId: "m2", at: iso(T0 + 4) } as const;
    expect(applyOpenWork(ledger, stale)).toBe(ledger);
    const closed = applyOpenWork(ledger, { ...stale, askId: "m3" });
    expect(closed).toEqual({ items: [], workers: [":w"], clearedAt: iso(T0 + 4) });
    // The same message is heard again after a restart.
    expect(applyOpenWork(ledger, asked(T0 + 3, "m3", false))).toBe(ledger);
  });

  it("lets a message that wants no report leave the work as it was", () => {
    const first = applyOpenWork(undefined, asked(T0, "m1"));
    const second = applyOpenWork(first, asked(T0 + 1, "m2", false));
    const unasked = (askId: string) =>
      ({ type: "unasked", key: ":w", askId, at: iso(T0 + 2) }) as const;
    expect(applyOpenWork(second, unasked("m2")).items).toEqual(first.items);
    expect(applyOpenWork(first, unasked("m1")).items).toEqual([]);
  });

  it("shows the turn that ended the last of the work, and one that T3 had to ask for", () => {
    const other = { threadId: "v", title: "Other" };
    const both = applyOpenWork(applyOpenWork(undefined, asked(T0, "m1")), {
      ...asked(T0, "n1"),
      target: other,
    });
    const close = (key: string, askId: string, runId: string, isResult?: true) =>
      ({
        type: "closed",
        key,
        askId,
        at: iso(T0 + 9),
        runId,
        ...(isResult && { isResult }),
      }) as const;
    const one = applyOpenWork(both, close(":w", "m1", "r1"));
    const none = applyOpenWork(one, close(":v", "n1", "r2"));
    expect(one.resultRuns).toBeUndefined();
    expect(isQuietReportTurn("r1", "Noted.", none)).toBe(true);
    expect(isQuietReportTurn("r2", "Noted.", none)).toBe(false);
    expect(isQuietReportTurn("r1", "Merge it?", none)).toBe(false);
    expect(applyOpenWork(both, close(":w", "m1", "r1", true)).resultRuns).toEqual(["r1"]);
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
