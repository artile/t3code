// The live mirror of Optimus's thread, its older pages, and a look into a thread elsewhere.
import { ThreadId } from "@t3tools/contracts/baseSchemas";

import type { ThreadStreamState } from "../../../../packages/client-runtime/src/state/threadStream.ts";
import type { Bridge, BridgeConfig, ChatState } from "../shared/protocol.ts";
import type { Host, Hosts, Reach } from "./host.ts";
import {
  activityOf,
  type EntryNames,
  isWorking,
  queuedMessages,
  readEntries,
  type ThreadRows,
} from "./thread.ts";

const LIVE_ENTRIES = 40;
/** History reads for one page of the chat: some hold only tool calls. */
const MAX_READS = 6;
const MAX_REMOTE_ENTRIES = 50;

export function makeChat(input: {
  readonly hosts: Hosts;
  readonly reach: Reach;
  readonly optimus: BridgeConfig["optimus"];
  readonly names: EntryNames;
  readonly readTitles: (host: Host, threadIds: readonly ThreadId[]) => Promise<void>;
}) {
  const { hosts, reach, optimus, names } = input;
  const optimusId = ThreadId.make(optimus.threadId);
  let thread: ThreadStreamState | null = null;
  /** Pages this desk showed in the chat, which it may serve. */
  const pageIds = new Set<string>();

  /** Threads that wrote here and that no shell names. */
  const unnamed = (messages: ThreadRows["messages"]) => [
    ...new Set(
      messages.flatMap(({ senderThreadId }) =>
        senderThreadId === undefined || names.titleOf(senderThreadId) !== undefined
          ? []
          : [senderThreadId],
      ),
    ),
  ];

  function readLive() {
    const projection = thread?.projection ?? null;
    if (thread === null || projection === null) return { entries: [], cursor: null };
    const rows: ThreadRows = {
      items: projection.visibleTurnItems,
      messages: projection.messages,
      cursor: thread.historyCursor,
    };
    const entries = readEntries(rows, names, queuedMessages(projection));
    return { entries, cursor: rows.cursor };
  }

  function present(entries: ChatState["entries"], earlier: string | null): ChatState {
    for (const { pages } of entries) for (const { pageId } of pages) pageIds.add(pageId);
    const online = hosts.get(optimus.environmentId)?.problem === null;
    const projection = online ? (thread?.projection ?? null) : null;
    return {
      threadId: optimus.threadId,
      environmentId: optimus.environmentId,
      running: projection !== null && isWorking(projection),
      activity: projection === null ? null : activityOf(projection),
      entries,
      earlier,
    };
  }
  /** `e:` older than this held entry; `h:` the server's own cursor. */
  const inHistory = (cursor: string | null) => (cursor === null ? null : `h:${cursor}`);

  function current(): ChatState {
    const live = readLive();
    const entries = live.entries.slice(-LIVE_ENTRIES);
    return entries.length < live.entries.length
      ? present(entries, `e:${entries[0]!.id}`)
      : present(entries, inHistory(live.cursor));
  }

  async function before(cursor: string): Promise<ChatState> {
    const value = cursor.slice(2);
    const live = readLive();
    let next: string | null = value;
    let until: string | null = null;
    if (cursor.startsWith("e:")) {
      const at = live.entries.findIndex(({ id }) => id === value);
      if (at >= 0) return present(live.entries.slice(0, at), inHistory(live.cursor));
      // A newer snapshot let the held rows go: that entry is in the history now.
      until = value;
      next = live.cursor;
    }
    const host = hosts.get(optimus.environmentId);
    if (host === undefined) return present([], null);
    for (let reads = 1; next !== null; reads += 1) {
      const rows: ThreadRows = await reach.readOlder(host, optimusId, next);
      const entries = readEntries(rows, names);
      next = rows.cursor;
      const at = until === null ? entries.length : entries.findIndex(({ id }) => id === until);
      if (at >= 0) until = null;
      const older = at >= 0 ? entries.slice(0, at) : [];
      if (older.length > 0 || reads >= MAX_READS) return present(older, inHistory(next));
    }
    return present([], null);
  }

  const readElsewhere: Bridge["readRemoteThread"] = async (environmentId, threadId, count) => {
    const host = hosts.get(environmentId);
    if (host === undefined || environmentId === optimus.environmentId)
      throw new Error("Not a linked machine.");
    const wanted = Math.min(Math.max(1, Math.floor(count)), MAX_REMOTE_ENTRIES);
    const id = ThreadId.make(threadId);
    const found = await reach.readThread(host, id);
    const { projection } = found;
    const strangers = unnamed(projection.messages);
    if (strangers.length > 0) await input.readTitles(host, strangers);
    let entries = readEntries(
      { items: projection.visibleTurnItems, messages: projection.messages, cursor: null },
      names,
    );
    let cursor = found.hasMoreHistory ? found.historyCursor : null;
    for (let reads = 0; entries.length < wanted && cursor !== null && reads < 3; reads += 1) {
      const older = await reach.readOlder(host, id, cursor);
      entries = readEntries(older, names).concat(entries);
      cursor = older.cursor;
    }
    return entries.slice(-wanted).map(({ at, from, name, text, pages }) => ({
      at,
      from: from === "tao" ? "Тао" : (name ?? projection.thread.title),
      text: [text, ...pages.map(({ title }) => `[картка: ${title}]`)].filter(Boolean).join("\n"),
    }));
  };

  return {
    follow: (next: ThreadStreamState) => {
      thread = next;
    },
    isLoaded: () => thread !== null,
    thread: () => thread?.projection?.thread,
    unnamedSenders: () => unnamed(thread?.projection?.messages ?? []),
    hasPage: (pageId: string) => pageIds.has(pageId),
    current,
    before,
    readElsewhere,
  };
}
