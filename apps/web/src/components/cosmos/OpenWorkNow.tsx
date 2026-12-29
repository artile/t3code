/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork copy is intentionally authored in Ukrainian */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CosmosOpenWorkItem } from "@t3tools/contracts/cosmosConsole";
import { isQuestion } from "@t3tools/shared/cardAlerts";
import { openWorkKey } from "@t3tools/shared/openWork";
import { SendIcon } from "lucide-react";

import { isThreadActivelyRunning } from "../../cosmos/cosmosDecisions";
import { useQuietThreadShell } from "../../state/entities";
import { textDirection } from "../../textDirection";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import { type ThreadNowItem, useThreadNowDisclosure } from "../chat/ThreadNow";
import { InlineButton } from "../ui/button";

type OpenThread = (threadId: ThreadId, environmentId?: EnvironmentId) => void;

const clock = (iso: string) => {
  const at = new Date(iso);
  const isToday = at.toDateString() === new Date().toDateString();
  return new Intl.DateTimeFormat("uk", {
    ...(isToday ? {} : { day: "numeric", month: "short" }),
    hour: "2-digit",
    minute: "2-digit",
  }).format(at);
};

function stateOf(item: CosmosOpenWorkItem, thread: EnvironmentThreadShell | null) {
  if (item.silentAt !== undefined) return "замовк";
  if (thread === null) return null;
  if (isThreadActivelyRunning(thread)) return "працює";
  if (
    thread.hasPendingUserInput ||
    thread.hasPendingApprovals ||
    (thread.source.waitingCards ?? []).some(isQuestion)
  )
    return "чекає на тебе";
  if ((thread.source.openWorkItems ?? []).length > 0 || thread.pendingBackgroundTasks.length > 0)
    return "чекає на свою роботу";
  return "зупинився";
}

function OpenWorkRow(props: {
  readonly here: EnvironmentId;
  readonly item: CosmosOpenWorkItem;
  readonly onOpenThread: OpenThread;
}) {
  const { item } = props;
  const threadId = ThreadId.make(item.threadId);
  const environmentId =
    item.environmentId === undefined ? props.here : EnvironmentId.make(item.environmentId);
  const thread = useQuietThreadShell(scopeThreadRef(environmentId, threadId));
  const title = thread?.title ?? item.title;
  const notes = [
    stateOf(item, thread),
    item.dueAt === undefined ? null : `звіт до ${clock(item.dueAt)}`,
    item.wokenAt === undefined || item.silentAt !== undefined ? null : "T3 нагадав агенту",
  ].filter((note) => note !== null);
  return (
    <ThreadDetailsControl
      part="backgroundAgent"
      onClick={() => props.onOpenThread(threadId, environmentId)}
    >
      <span dir={textDirection(title)} className="min-w-0 flex-1 truncate text-start">
        {title}
      </span>
      <span className="shrink-0 text-muted-foreground/70">
        {notes.length > 0 ? `${notes.join(" · ")} · ` : ""}з {clock(item.askedAt)}
      </span>
    </ThreadDetailsControl>
  );
}

function OpenWorkToggle() {
  const { open, setOpen, panelId } = useThreadNowDisclosure();
  return (
    <InlineButton aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
      {open ? "Сховати" : "Показати"}
    </InlineButton>
  );
}

function OpenWorkPanel(props: {
  readonly here: EnvironmentId;
  readonly items: ReadonlyArray<CosmosOpenWorkItem>;
  readonly onOpenThread: OpenThread;
}) {
  const { open, panelId } = useThreadNowDisclosure();
  if (!open) return null;
  return (
    <div
      id={panelId}
      role="region"
      aria-label="У роботі"
      className="mb-1.5 max-h-96 overflow-y-auto ps-4 pe-0.5"
    >
      {props.items.map((item) => (
        <OpenWorkRow
          key={openWorkKey(item)}
          here={props.here}
          item={item}
          onOpenThread={props.onOpenThread}
        />
      ))}
    </div>
  );
}

/** What the thread sent to other threads and still waits for. T3 keeps the list, not the agent. */
export function openWorkNowItem(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly items: ReadonlyArray<CosmosOpenWorkItem>;
  readonly onOpenThread: OpenThread;
}): ThreadNowItem | null {
  const { environmentId, items } = input;
  if (items.length === 0) return null;
  return {
    id: `open-work:${input.threadId}`,
    icon: <SendIcon />,
    title: `У роботі ${items.length}`,
    description: items.map((item) => item.title).join(", "),
    actions: <OpenWorkToggle />,
    details: <OpenWorkPanel here={environmentId} items={items} onOpenThread={input.onOpenThread} />,
  };
}
