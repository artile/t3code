/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork Decision Overlay is intentionally authored in Ukrainian */
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import type { CosmosDecisionOption, CosmosStatusLine } from "@t3tools/contracts/cosmosConsole";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import {
  AlertTriangleIcon,
  ArrowRightCircleIcon,
  BotIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleIcon,
  ClockIcon,
  ExternalLinkIcon,
  FileTextIcon,
  GitForkIcon,
  OctagonAlertIcon,
  SendIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import {
  acknowledgeAllNotes,
  acknowledgeNote,
  closeDecisionOverlay,
  decisionDraftsAtom,
  decisionInboxAtom,
  decisionOverlayOpenAtom,
  decisionOverlayTabAtom,
  dismissDecision,
  formatDecisionReplyText,
  formatWaitingAge,
  hydrateDecisionFromProjection,
  isDraftReady,
  type LiveDecisionItem,
  type LiveHighSignalNote,
  markDecisionDispatched,
  openDecisionOverlay,
  publishNotchHudCounts,
  toggleDecisionOverlay,
  updateDecisionDraft,
} from "../../cosmos/cosmosDecisions";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn, newMessageId } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { registerCommands } from "../../shortcuts/dispatcher";
import { threadEnvironment, useEnvironmentThread } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { toastManager } from "../ui/toast";

const CHANNEL_STYLE: Record<string, string> = {
  gmail: "border-destructive/30 bg-destructive/10 text-destructive",
  email: "border-destructive/30 bg-destructive/10 text-destructive",
  telegram: "border-info/30 bg-info/10 text-info",
  whatsapp: "border-success/30 bg-success/10 text-success",
};

function channelBadgeClass(channel: string): string {
  return CHANNEL_STYLE[channel.toLowerCase()] ?? "border-border bg-secondary/70 text-foreground";
}

function InlineCodeText({ text }: { readonly text: string }) {
  const tokens: Array<{ readonly key: string; readonly code: boolean; readonly value: string }> =
    [];
  let cursor = 0;
  for (const part of text.split(/(`[^`]+`)/g)) {
    const isCode = part.startsWith("`") && part.endsWith("`");
    tokens.push({
      key: `${cursor}:${part.length}`,
      code: isCode,
      value: isCode ? part.slice(1, -1) : part,
    });
    cursor += part.length;
  }
  return (
    <>
      {tokens.map((token) =>
        token.code ? (
          <code
            key={token.key}
            className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground"
          >
            {token.value}
          </code>
        ) : (
          <span key={token.key}>{token.value}</span>
        ),
      )}
    </>
  );
}

/** 1:1 OpenUI `@status` block: nested items with green ✓, orange →, red clock/alert, grey ○. */
function OuiStatusBlock({
  title = "Прогрес",
  lines,
}: {
  readonly title?: string;
  readonly lines: ReadonlyArray<CosmosStatusLine>;
}) {
  if (lines.length === 0) return null;
  const seen = new Map<string, number>();
  const keyedLines = lines.map((line) => {
    const base = `${line.state}:${line.indent ?? 0}:${line.text}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { key: `${base}#${count}`, line };
  });
  return (
    <div className="rounded-lg border border-border bg-card/50 p-4">
      <h4 className="mb-2.5 text-base font-semibold leading-snug text-foreground">{title}</h4>
      <ul className="flex flex-col gap-1.5">
        {keyedLines.map(({ key, line }) => {
          const indentPx = (line.indent ?? 0) * 20;
          const isBlocked = line.state === "!";
          const isTodo = line.state === "-";
          return (
            <li
              key={key}
              style={indentPx > 0 ? { paddingLeft: `${indentPx}px` } : undefined}
              className="flex items-start gap-2.5 text-sm leading-relaxed"
            >
              <span className="mt-0.5 flex size-4.5 shrink-0 items-center justify-center">
                {line.state === "+" ? (
                  <CheckCircle2Icon className="size-4 text-success" />
                ) : line.state === ">" ? (
                  <ArrowRightCircleIcon className="size-4 text-warning" />
                ) : line.state === "~" ? (
                  <ClockIcon className="size-4 text-destructive" />
                ) : line.state === "!" ? (
                  <OctagonAlertIcon className="size-4 text-destructive" />
                ) : (
                  <CircleIcon className="size-4 text-muted-foreground" />
                )}
              </span>
              <span
                className={cn(
                  isBlocked
                    ? "text-destructive"
                    : isTodo
                      ? "text-muted-foreground"
                      : "text-foreground/90",
                )}
              >
                <InlineCodeText text={line.text} />
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** 1:1 OpenUI folded `@files` disclosure with per-file copy buttons. */
function OuiFilesDisclosure({ files }: { readonly files: ReadonlyArray<string> }) {
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  if (files.length === 0) return null;
  const copy = (path: string) => {
    void navigator.clipboard?.writeText(path);
    setCopiedPath(path);
    setTimeout(() => setCopiedPath((curr) => (curr === path ? null : curr)), 1400);
  };
  return (
    <details className="group rounded-lg border border-border bg-card/40 px-3.5 py-2.5 text-sm">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-xs font-medium text-muted-foreground hover:text-foreground">
        <ChevronRightIcon className="size-3.5 shrink-0 transition-transform group-open:rotate-90" />
        <span>Файли ({files.length})</span>
      </summary>
      <ul className="mt-2.5 flex flex-col gap-1.5 border-t border-border/60 pt-2.5">
        {files.map((filePath) => (
          <li key={filePath} className="flex min-w-0 items-center justify-between gap-2">
            <span className="truncate font-mono text-xs text-primary">{filePath}</span>
            <button
              type="button"
              onClick={() => copy(filePath)}
              className={cn(
                "shrink-0 rounded-full border px-2 py-0.5 text-2xs transition-colors",
                copiedPath === filePath
                  ? "border-success/60 text-success"
                  : "border-border text-muted-foreground hover:text-foreground",
              )}
            >
              {copiedPath === filePath ? "copied" : "copy"}
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** 1:1 OpenUI checkbox option row: green recommended checkbox, aligned Kbd, and circular `?` why popover. */
function OuiOptionRow({
  index,
  option,
  checked,
  onToggle,
}: {
  readonly index: number;
  readonly option: CosmosDecisionOption;
  readonly checked: boolean;
  readonly onToggle: () => void;
}) {
  const [whyOpen, setWhyOpen] = useState(false);
  return (
    <div
      className={cn(
        "rounded-md px-2.5 py-2 transition-colors",
        checked ? "bg-info/10" : "hover:bg-muted/60",
      )}
    >
      <div className="flex items-start gap-2.5">
        <button
          type="button"
          role="checkbox"
          aria-checked={checked}
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-start gap-2.5 text-left"
        >
          <div className="flex h-5.5 shrink-0 items-center gap-2">
            <span
              className={cn(
                "flex size-4 shrink-0 items-center justify-center rounded border text-3xs font-bold transition-colors",
                checked
                  ? "border-primary bg-primary text-primary-foreground"
                  : option.recommended
                    ? "border-success bg-success/20"
                    : "border-muted-foreground/50 bg-transparent",
              )}
            >
              {checked ? <CheckIcon className="size-3" strokeWidth={3} /> : null}
            </span>
            <Kbd className="shrink-0">{index + 1}</Kbd>
          </div>
          <span className="min-w-0 flex-1 text-sm leading-relaxed text-foreground">
            {option.label}
          </span>
        </button>

        {option.why ? (
          <button
            type="button"
            aria-label="Пояснення"
            aria-expanded={whyOpen}
            onClick={(event) => {
              event.stopPropagation();
              setWhyOpen((prev) => !prev);
            }}
            className={cn(
              "mt-0.5 flex size-4.5 shrink-0 items-center justify-center rounded-full border text-2xs font-semibold transition-colors",
              whyOpen
                ? "border-primary text-foreground"
                : "border-border text-muted-foreground hover:border-foreground/50 hover:text-foreground",
            )}
          >
            ?
          </button>
        ) : null}
      </div>

      {whyOpen && option.why ? (
        <div className="mt-1.5 ml-13 rounded-md border border-border bg-popover px-2.5 py-1.5 text-xs leading-relaxed text-muted-foreground shadow-xs">
          {option.why}
        </div>
      ) : null}
    </div>
  );
}

function isEditableElement(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

/**
 * Native hotkey Decision Overlay + High-Signal Notes (Acknowledge) over T3 Code.
 * Zero HQ: reads live T3 threads and dispatches real `createdBy: "user"` replies to target threads.
 */
export function DecisionOverlay() {
  const open = useAtomValue(decisionOverlayOpenAtom);
  const activeTab = useAtomValue(decisionOverlayTabAtom);
  const inbox = useAtomValue(decisionInboxAtom);
  const drafts = useAtomValue(decisionDraftsAtom);
  const nowMinute = useNowMinute();
  const navigate = useNavigate();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [selectedNoteKey, setSelectedNoteKey] = useState<string | null>(null);
  const [noteSelectedActionIds, setNoteSelectedActionIds] = useState<ReadonlyArray<string>>([]);
  const [noteReplyText, setNoteReplyText] = useState("");
  const [sendingKeys, setSendingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [noiseOpen, setNoiseOpen] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const customInputRef = useRef<HTMLTextAreaElement | null>(null);
  const noteReplyInputRef = useRef<HTMLTextAreaElement | null>(null);

  const rawSelectedDecision =
    inbox.decisions.find((item) => item.key === selectedKey) ?? inbox.decisions[0] ?? null;
  const needsProjectionHydration =
    open &&
    activeTab === "decisions" &&
    rawSelectedDecision !== null &&
    rawSelectedDecision.source !== "cosmos";
  const selectedThreadState = useEnvironmentThread(
    needsProjectionHydration ? rawSelectedDecision.environmentId : null,
    needsProjectionHydration ? rawSelectedDecision.threadId : null,
  );
  const selectedDecision =
    rawSelectedDecision !== null
      ? hydrateDecisionFromProjection(
          rawSelectedDecision,
          Option.getOrNull(selectedThreadState.data),
        )
      : null;
  const selectedNote =
    inbox.notes.find((item) => item.key === selectedNoteKey) ?? inbox.notes[0] ?? null;

  // Keep Notch HUD counts synced whenever un-acked Decisions or Notes change.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes live counts to the external desktop/proto Notch HUD host
  useEffect(() => {
    publishNotchHudCounts({
      decisions: inbox.decisions.length,
      notes: inbox.notes.length,
    });
  }, [inbox.decisions.length, inbox.notes.length]);

  // Listen for `decisions.toggle` shortcut (⌘G) and external Notch click messages.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to global keybinding dispatcher and external Notch host window messages
  useEffect(() => {
    const dispose = registerCommands({
      "decisions.toggle": (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        toggleDecisionOverlay();
      },
    });
    const openBestTab = (requested?: unknown) => {
      const nextTab =
        requested === "decisions" || requested === "notes"
          ? requested
          : appAtomRegistry.get(decisionInboxAtom).decisions.length === 0 &&
              appAtomRegistry.get(decisionInboxAtom).notes.length > 0
            ? "notes"
            : "decisions";
      openDecisionOverlay(nextTab);
    };
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { readonly type?: unknown; readonly tab?: unknown } | null;
      if (data?.type === "t3:open-decision-overlay") {
        openBestTab(data.tab);
      }
    };
    const disposeNotchBridge =
      window.desktopBridge?.onOpenDecisionOverlay?.(() => openBestTab()) ?? undefined;
    window.addEventListener("message", onMessage);
    return () => {
      dispose();
      disposeNotchBridge?.();
      window.removeEventListener("message", onMessage);
    };
  }, []);

  const dispatchOne = async (item: LiveDecisionItem, silent = false): Promise<boolean> => {
    if (sendingKeys.has(item.key)) return false;
    const draft = drafts.get(item.key);
    const text = formatDecisionReplyText(item, draft);
    setSendingKeys((prev) => new Set(prev).add(item.key));
    const result = await startTurn({
      environmentId: item.environmentId,
      input: {
        threadId: item.threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text,
          attachments: [],
        },
        modelSelection: item.thread.modelSelection,
        runtimeMode: item.thread.runtimeMode,
        interactionMode: item.thread.interactionMode,
        createdAt: new Date().toISOString(),
      },
    });
    setSendingKeys((prev) => {
      const next = new Set(prev);
      next.delete(item.key);
      return next;
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: `Не вдалося надіслати в ${item.roleLabel}`,
          description: "Спробуй ще раз або відкрий тред напряму.",
        });
      }
      return false;
    }
    const currentIndex = inbox.decisions.findIndex((d) => d.key === item.key);
    const nextItem = inbox.decisions[currentIndex + 1] ?? inbox.decisions[currentIndex - 1] ?? null;
    if (nextItem !== null) setSelectedKey(nextItem.key);
    markDecisionDispatched(item.key);
    if (!silent) {
      toastManager.add({
        type: "success",
        title: `Надіслано в ${item.roleLabel}`,
        description: text.split("\n")[0] ?? text,
        timeout: 2400,
      });
    }
    return true;
  };

  const readyItems = inbox.decisions.filter((item) => isDraftReady(drafts.get(item.key)));

  const dispatchBatch = async () => {
    if (readyItems.length === 0) return;
    let sent = 0;
    const targets: string[] = [];
    for (const item of readyItems) {
      const ok = await dispatchOne(item, true);
      if (ok) {
        sent += 1;
        targets.push(item.roleLabel);
      }
    }
    if (sent > 0) {
      toastManager.add({
        type: "success",
        title: `Пакетно надіслано (${sent})`,
        description: targets.join(", "),
        timeout: 2800,
      });
    }
  };

  const openTargetThread = (
    environmentId: LiveDecisionItem["environmentId"],
    threadId: LiveDecisionItem["threadId"],
  ) => {
    closeDecisionOverlay();
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
  };

  const toggleOption = (decisionKey: string, optionId: string) => {
    updateDecisionDraft(decisionKey, (current) => {
      const exists = current.selectedOptionIds.includes(optionId);
      return {
        ...current,
        selectedOptionIds: exists
          ? current.selectedOptionIds.filter((id) => id !== optionId)
          : [...current.selectedOptionIds, optionId],
      };
    });
  };

  const toggleNoteAction = (actionId: string) => {
    setNoteSelectedActionIds((prev) =>
      prev.includes(actionId) ? prev.filter((id) => id !== actionId) : [...prev, actionId],
    );
  };

  const noteHasReplyPayload = noteSelectedActionIds.length > 0 || noteReplyText.trim().length > 0;

  const ackOneNote = (note: LiveHighSignalNote) => {
    const idx = inbox.notes.findIndex((item) => item.key === note.key);
    const nextNote = inbox.notes[idx + 1] ?? inbox.notes[idx - 1] ?? null;
    if (nextNote !== null) setSelectedNoteKey(nextNote.key);
    setNoteSelectedActionIds([]);
    setNoteReplyText("");
    acknowledgeNote(note.key);
  };

  const replyAndAckNote = async (note: LiveHighSignalNote) => {
    const picked = note.nextActions.filter((action) => noteSelectedActionIds.includes(action.id));
    const lines: string[] = picked.map((action) => `✓ ${action.label}`);
    const custom = noteReplyText.trim();
    if (custom.length > 0) {
      lines.push(lines.length > 0 ? `Коментар: ${custom}` : custom);
    }
    const text = lines.join("\n");
    if (text.length === 0) {
      ackOneNote(note);
      return;
    }
    if (sendingKeys.has(note.key)) return;
    setSendingKeys((prev) => new Set(prev).add(note.key));
    const result = await startTurn({
      environmentId: note.environmentId,
      input: {
        threadId: note.threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text,
          attachments: [],
        },
        modelSelection: note.thread.modelSelection,
        runtimeMode: note.thread.runtimeMode,
        interactionMode: note.thread.interactionMode,
        createdAt: new Date().toISOString(),
      },
    });
    setSendingKeys((prev) => {
      const next = new Set(prev);
      next.delete(note.key);
      return next;
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: `Не вдалося надіслати в ${note.roleLabel}`,
          description: "Спробуй ще раз або відкрий тред напряму.",
        });
      }
      return;
    }
    ackOneNote(note);
    toastManager.add({
      type: "success",
      title: `Надіслано в ${note.roleLabel} і змахнуто`,
      description: text.split("\n")[0] ?? text,
      timeout: 2400,
    });
  };

  const onOverlayKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (!open) return;
    const targetInsideOverlay =
      event.target instanceof Node && (dialogRef.current?.contains(event.target) ?? false);
    const editingInsideOverlay = targetInsideOverlay && isEditableElement(event.target);

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (editingInsideOverlay && event.target instanceof HTMLElement) {
        event.target.blur();
        dialogRef.current?.focus({ preventScroll: true });
        return;
      }
      closeDecisionOverlay();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
      if (event.key === "1" || event.code === "Digit1") {
        event.preventDefault();
        event.stopPropagation();
        appAtomRegistry.set(decisionOverlayTabAtom, "decisions");
        return;
      }
      if (event.key === "2" || event.code === "Digit2") {
        event.preventDefault();
        event.stopPropagation();
        appAtomRegistry.set(decisionOverlayTabAtom, "notes");
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
      if (event.isComposing) return;
      if (activeTab === "decisions" && selectedDecision !== null) {
        event.preventDefault();
        event.stopPropagation();
        void dispatchOne(selectedDecision);
        return;
      }
      if (activeTab === "notes" && selectedNote !== null) {
        event.preventDefault();
        event.stopPropagation();
        void replyAndAckNote(selectedNote);
        return;
      }
    }
    if (editingInsideOverlay) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;

    const digitMatch = !event.shiftKey ? /^Digit([1-9])$/.exec(event.code) : null;
    const pressedDigit =
      digitMatch !== null
        ? Number(digitMatch[1])
        : /^[1-9]$/.test(event.key)
          ? Number(event.key)
          : null;

    if (activeTab === "decisions" && inbox.decisions.length > 0 && selectedDecision !== null) {
      const idx = inbox.decisions.findIndex((item) => item.key === selectedDecision.key);
      if (event.key === "ArrowDown" || event.code === "KeyJ") {
        event.preventDefault();
        event.stopPropagation();
        const next = inbox.decisions[(idx + 1) % inbox.decisions.length];
        if (next) setSelectedKey(next.key);
      } else if (event.key === "ArrowUp" || event.code === "KeyK") {
        event.preventDefault();
        event.stopPropagation();
        const prev = inbox.decisions[(idx - 1 + inbox.decisions.length) % inbox.decisions.length];
        if (prev) setSelectedKey(prev.key);
      } else if (event.code === "KeyD" && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        const nextItem = inbox.decisions[idx + 1] ?? inbox.decisions[idx - 1] ?? null;
        if (nextItem !== null) setSelectedKey(nextItem.key);
        dismissDecision(selectedDecision.key);
      } else if (pressedDigit !== null) {
        const option = selectedDecision.options[pressedDigit - 1];
        if (option !== undefined) {
          event.preventDefault();
          event.stopPropagation();
          toggleOption(selectedDecision.key, option.id);
        } else if (pressedDigit === selectedDecision.options.length + 1) {
          event.preventDefault();
          event.stopPropagation();
          customInputRef.current?.focus();
        }
      }
    } else if (activeTab === "notes" && inbox.notes.length > 0 && selectedNote !== null) {
      const idx = inbox.notes.findIndex((item) => item.key === selectedNote.key);
      if (event.key === "ArrowDown" || event.code === "KeyJ") {
        event.preventDefault();
        event.stopPropagation();
        const next = inbox.notes[(idx + 1) % inbox.notes.length];
        if (next) {
          setSelectedNoteKey(next.key);
          setNoteSelectedActionIds([]);
          setNoteReplyText("");
        }
      } else if (event.key === "ArrowUp" || event.code === "KeyK") {
        event.preventDefault();
        event.stopPropagation();
        const prev = inbox.notes[(idx - 1 + inbox.notes.length) % inbox.notes.length];
        if (prev) {
          setSelectedNoteKey(prev.key);
          setNoteSelectedActionIds([]);
          setNoteReplyText("");
        }
      } else if (event.code === "KeyA" && event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        acknowledgeAllNotes(inbox.notes.map((n) => n.key));
      } else if (event.code === "KeyA") {
        event.preventDefault();
        event.stopPropagation();
        ackOneNote(selectedNote);
      } else if (pressedDigit !== null) {
        const action = selectedNote.nextActions[pressedDigit - 1];
        if (action !== undefined) {
          event.preventDefault();
          event.stopPropagation();
          toggleNoteAction(action.id);
        } else if (pressedDigit === selectedNote.nextActions.length + 1) {
          event.preventDefault();
          event.stopPropagation();
          noteReplyInputRef.current?.focus();
        }
      }
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves focus out of the background composer and captures overlay hotkeys while open
  useEffect(() => {
    if (!open) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && !dialogRef.current?.contains(active)) {
      previousFocusRef.current = active;
      active.blur();
    }
    window.focus();
    dialogRef.current?.focus({ preventScroll: true });
    const handler = (event: KeyboardEvent) => onOverlayKeyDown(event);
    window.addEventListener("keydown", handler, true);
    return () => {
      window.removeEventListener("keydown", handler, true);
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev !== null && prev.isConnected) {
        prev.focus({ preventScroll: true });
      }
    };
  }, [open]);

  if (!open) return null;

  const selectedDraft = selectedDecision !== null ? drafts.get(selectedDecision.key) : undefined;
  const selectedSending = selectedDecision !== null && sendingKeys.has(selectedDecision.key);
  const suppressedRows = inbox.suppressedNoise.slice(0, 8).map((entry) => ({
    key: `${entry.threadTitle}::${entry.reason}`,
    entry,
  }));

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-background/75 p-4 backdrop-blur-xs"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeDecisionOverlay();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Decision Overlay"
      data-testid="decision-overlay"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        style={{
          height: "min(820px, calc(100dvh - 56px))",
          width: "min(1260px, calc(100vw - 40px))",
        }}
        className="flex flex-col overflow-hidden rounded-xl border border-border bg-popover font-sans text-popover-foreground antialiased shadow-2xl focus:outline-none"
      >
        {/* Header */}
        <header className="flex items-center justify-between gap-3 border-b border-border bg-card/70 px-5 py-3">
          <div className="flex items-center gap-2">
            <div className="inline-flex items-center gap-1 rounded-lg border border-border bg-background/60 p-1">
              <button
                type="button"
                onClick={() => appAtomRegistry.set(decisionOverlayTabAtom, "decisions")}
                className={cn(
                  "inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                  activeTab === "decisions"
                    ? "bg-secondary text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <GitForkIcon className="size-4 text-info" />
                <span>Decisions</span>
                <span className="rounded-full bg-info/15 px-2 py-0.5 text-xs font-semibold tabular-nums text-info">
                  {inbox.decisions.length}
                </span>
              </button>
              <button
                type="button"
                onClick={() => appAtomRegistry.set(decisionOverlayTabAtom, "notes")}
                className={cn(
                  "inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                  activeTab === "notes"
                    ? "bg-secondary text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <FileTextIcon className="size-4" />
                <span>Notes</span>
                <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold tabular-nums text-foreground">
                  {inbox.notes.length}
                </span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <span className="hidden items-center gap-1 text-xs text-muted-foreground md:inline-flex">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd>
              {activeTab === "decisions" ? (
                <>
                  <Kbd>1-9</Kbd>
                  <Kbd>↵</Kbd>
                </>
              ) : (
                <>
                  <Kbd>1</Kbd>
                  <Kbd>↵</Kbd>
                  <Kbd>⇧A</Kbd>
                </>
              )}
            </span>
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={closeDecisionOverlay}
              aria-label="Закрити Decision Overlay"
            >
              <XIcon className="size-4" />
            </Button>
          </div>
        </header>

        {/* Body */}
        {activeTab === "decisions" ? (
          inbox.decisions.length === 0 || selectedDecision === null ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
              <div className="flex size-11 items-center justify-center rounded-full bg-success/15 text-success">
                <CheckIcon className="size-5" />
              </div>
              <div className="text-sm font-semibold text-foreground">Усі вилки прийнято</div>
              <p className="max-w-sm text-xs text-muted-foreground">
                Жоден тред не чекає на рішення.
                {inbox.notes.length > 0
                  ? ` Залишилось ${inbox.notes.length} high-signal notes для перегляду.`
                  : " Notch HUD автоматично зник."}
              </p>
              {inbox.notes.length > 0 ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => appAtomRegistry.set(decisionOverlayTabAtom, "notes")}
                >
                  Переглянути Notes ({inbox.notes.length})
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col md:flex-row">
              {/* Left Queue */}
              <div
                className="flex shrink-0 flex-col gap-1 overflow-y-auto border-b border-border bg-background/35 p-2 md:w-60 md:border-r md:border-b-0"
                role="listbox"
                aria-label="Черга рішень"
              >
                {inbox.decisions.map((item) => {
                  const isSelected = item.key === selectedDecision.key;
                  const ready = isDraftReady(drafts.get(item.key));
                  return (
                    <button
                      key={item.key}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => setSelectedKey(item.key)}
                      className={cn(
                        "flex flex-col gap-1 rounded-lg border p-2.5 text-left transition-colors",
                        isSelected
                          ? "border-primary/60 bg-card shadow-xs"
                          : "border-transparent hover:bg-secondary/50",
                      )}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="truncate font-semibold text-foreground">
                          {item.roleLabel}
                        </span>
                        <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
                          {formatWaitingAge(item.createdAt, nowMinute)}
                        </span>
                      </div>
                      <div className="line-clamp-2 text-sm leading-snug text-foreground/90">
                        {item.question}
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-0.5 text-2xs">
                        <span
                          className={cn(
                            "rounded border px-1.5 py-0.5 font-medium",
                            channelBadgeClass(item.channel),
                          )}
                        >
                          {item.channel}
                        </span>
                        {ready ? (
                          <span className="font-medium text-success">✓ Чернетка готова</span>
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Right Expanded Decision Card */}
              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border/70 bg-card/30 px-5 py-3">
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <span className="max-w-md truncate rounded-md border border-border bg-secondary px-2 py-0.5 text-xs font-semibold">
                      {selectedDecision.roleLabel}
                    </span>
                    <span
                      className={cn(
                        "shrink-0 rounded-md border px-2 py-0.5 text-2xs font-medium",
                        channelBadgeClass(selectedDecision.channel),
                      )}
                    >
                      {selectedDecision.channel}
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-background/60 px-2 py-0.5 font-mono text-2xs tabular-nums text-muted-foreground">
                      <ClockIcon className="size-3" />
                      {formatWaitingAge(selectedDecision.createdAt, nowMinute)}
                    </span>
                    {selectedDecision.threadTitle !== selectedDecision.roleLabel ? (
                      <span className="min-w-0 truncate text-xs text-muted-foreground">
                        {selectedDecision.threadTitle}
                      </span>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => {
                        const idx = inbox.decisions.findIndex(
                          (item) => item.key === selectedDecision.key,
                        );
                        const nextItem =
                          inbox.decisions[idx + 1] ?? inbox.decisions[idx - 1] ?? null;
                        if (nextItem !== null) setSelectedKey(nextItem.key);
                        dismissDecision(selectedDecision.key);
                      }}
                    >
                      <span>Сховати</span>
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() =>
                        openTargetThread(selectedDecision.environmentId, selectedDecision.threadId)
                      }
                    >
                      <span>Відкрити тред</span>
                      <ExternalLinkIcon className="size-3" />
                    </Button>
                  </div>
                </div>

                {/* Spacious 2-column reading + deciding layout on wide screens */}
                <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-12 lg:overflow-hidden">
                  {/* Left: Context, facts, agent actions & proposed draft */}
                  <div className="flex flex-col gap-3.5 border-b border-border/70 p-5 lg:col-span-7 lg:min-h-0 lg:overflow-y-auto lg:border-r lg:border-b-0">
                    <div className="rounded-lg border border-border/80 bg-secondary/35 p-4">
                      <div className="mb-1.5 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Контекст / тригер
                        {selectedDecision.author ? ` · ${selectedDecision.author}` : ""}
                      </div>
                      <p className="text-sm leading-relaxed text-foreground/90">
                        {selectedDecision.trigger}
                      </p>

                      {selectedDecision.facts.length > 0 ? (
                        <dl className="mt-3.5 grid grid-cols-2 gap-x-4 gap-y-2.5 border-t border-border/60 pt-3.5">
                          {selectedDecision.facts.map((fact) => (
                            <div key={fact.label} className="min-w-0">
                              <dt className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
                                {fact.label}
                              </dt>
                              <dd className="truncate text-sm font-medium text-foreground">
                                {fact.value}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      ) : null}

                      {selectedDecision.details.length > 0 ? (
                        <ul className="mt-3.5 flex flex-col gap-2 border-t border-border/60 pt-3.5 text-sm leading-relaxed text-foreground/90">
                          {selectedDecision.details.map((line) => (
                            <li key={line} className="flex items-start gap-2.5">
                              <span className="mt-2 size-1.5 shrink-0 rounded-full bg-muted-foreground/60" />
                              <span>
                                <InlineCodeText text={line} />
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>

                    <OuiStatusBlock lines={selectedDecision.statusLines} />
                    <OuiFilesDisclosure files={selectedDecision.files} />

                    {/* Agent Proposed Decision / Draft */}
                    {selectedDecision.proposal ? (
                      <div className="rounded-lg border border-info/30 border-l-2 border-l-info bg-info/10 p-4">
                        <div className="mb-1.5 inline-flex items-center gap-1.5 text-2xs font-semibold uppercase tracking-wider text-info">
                          <BotIcon className="size-3.5" />
                          <span>Пропоноване рішення / чернетка</span>
                        </div>
                        <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground/90">
                          <InlineCodeText text={selectedDecision.proposal} />
                        </p>
                      </div>
                    ) : null}
                  </div>

                  {/* Right: OpenUI @questions card */}
                  <div className="flex flex-col gap-3 p-5 lg:col-span-5 lg:min-h-0 lg:overflow-y-auto">
                    <div className="rounded-lg border border-border bg-card/50 p-4">
                      <div className="mb-3 flex items-start justify-between gap-2">
                        <h3 className="text-sm font-semibold leading-snug text-foreground">
                          {selectedDecision.question}
                        </h3>
                        <span className="shrink-0 text-xs text-muted-foreground">
                          1–{selectedDecision.options.length + 1}
                        </span>
                      </div>

                      <div className="flex flex-col gap-0.5">
                        {selectedDecision.options.map((option, index) => (
                          <OuiOptionRow
                            key={option.id}
                            index={index}
                            option={option}
                            checked={selectedDraft?.selectedOptionIds.includes(option.id) ?? false}
                            onToggle={() => toggleOption(selectedDecision.key, option.id)}
                          />
                        ))}

                        {/* Custom reply row aligned with OpenUI options (hotkey N+1 focuses, Enter sends) */}
                        <div
                          onClick={() => customInputRef.current?.focus()}
                          className={cn(
                            "mt-1.5 flex items-start gap-2.5 rounded-md border px-2.5 py-2 transition-colors focus-within:border-primary/70 focus-within:bg-muted/40",
                            (selectedDraft?.customText.trim().length ?? 0) > 0
                              ? "border-primary/60 bg-info/10"
                              : "border-border/80 bg-transparent hover:border-foreground/30",
                          )}
                        >
                          <div className="flex h-5.5 shrink-0 items-center gap-2">
                            <span
                              className={cn(
                                "flex size-4 shrink-0 items-center justify-center rounded border text-3xs font-bold",
                                (selectedDraft?.customText.trim().length ?? 0) > 0
                                  ? "border-primary bg-primary text-primary-foreground"
                                  : "border-muted-foreground/50",
                              )}
                            >
                              {(selectedDraft?.customText.trim().length ?? 0) > 0 ? (
                                <CheckIcon className="size-3" strokeWidth={3} />
                              ) : null}
                            </span>
                            <Kbd className="shrink-0">{selectedDecision.options.length + 1}</Kbd>
                          </div>
                          <textarea
                            ref={customInputRef}
                            aria-label={`Своя відповідь у ${selectedDecision.roleLabel}`}
                            value={selectedDraft?.customText ?? ""}
                            onChange={(event) => {
                              const value = event.target.value;
                              updateDecisionDraft(selectedDecision.key, (current) => ({
                                ...current,
                                customText: value,
                              }));
                            }}
                            rows={2}
                            className="w-full min-w-0 flex-1 resize-y bg-transparent text-sm leading-relaxed text-foreground focus:outline-none"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Pinned bottom-right action bar */}
                <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border bg-popover/95 px-5 py-3">
                  {readyItems.length > 1 ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={sendingKeys.size > 0}
                      onClick={() => void dispatchBatch()}
                    >
                      Надіслати пакетом ({readyItems.length})
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    disabled={selectedSending}
                    onClick={() => void dispatchOne(selectedDecision)}
                  >
                    <SendIcon className="size-3.5" />
                    <span>
                      {selectedSending
                        ? "Надсилаю…"
                        : isDraftReady(selectedDraft)
                          ? "Надіслати"
                          : "Прийняти рекомендоване"}
                    </span>
                    <span className="ml-0.5 inline-flex items-center rounded border border-primary-foreground/30 px-1 py-0.5 font-mono text-3xs leading-none">
                      ↵
                    </span>
                  </Button>
                </div>
              </div>
            </div>
          )
        ) : /* High-Signal Notes (Acknowledge) Tab — Master-Detail matching Decisions */
        inbox.notes.length === 0 || selectedNote === null ? (
          <div className="flex flex-1 flex-col justify-between p-6">
            <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
              <div className="flex size-11 items-center justify-center rounded-full bg-success/15 text-success">
                <CheckIcon className="size-5" />
              </div>
              <div className="text-sm font-semibold">Усі нотатки переглянуто</div>
              <p className="max-w-sm text-xs text-muted-foreground">
                Тут з&apos;являються лише high-signal результати та критичні алерти.
                {inbox.decisions.length === 0 ? " Notch HUD автоматично зник." : ""}
              </p>
              {inbox.decisions.length > 0 ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => appAtomRegistry.set(decisionOverlayTabAtom, "decisions")}
                >
                  Перейти до Decisions ({inbox.decisions.length})
                </Button>
              ) : null}
            </div>

            <div className="rounded-lg border border-dashed border-border/80 bg-background/40 px-3 py-2 text-2xs text-muted-foreground">
              <button
                type="button"
                onClick={() => setNoiseOpen((prev) => !prev)}
                className="flex w-full items-center justify-between gap-2 text-left font-medium hover:text-foreground"
              >
                <span>
                  Фільтр шуму: приховано {inbox.suppressedNoise.length} низькосигнальних подій
                  (пінги, тихі ходи, рутина)
                </span>
                {noiseOpen ? (
                  <ChevronDownIcon className="size-3.5 shrink-0" />
                ) : (
                  <ChevronRightIcon className="size-3.5 shrink-0" />
                )}
              </button>
              {noiseOpen && suppressedRows.length > 0 ? (
                <div className="mt-2 flex flex-col gap-1 border-t border-border/60 pt-2 font-mono text-3xs">
                  {suppressedRows.map(({ key, entry }) => (
                    <div key={key} className="truncate">
                      · {entry.threadTitle}: {entry.reason}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col md:flex-row">
            {/* Left Notes Queue */}
            <div className="flex min-h-0 shrink-0 flex-col border-b border-border bg-background/35 md:w-60 md:border-r md:border-b-0">
              <div
                className="flex flex-1 flex-col gap-1 overflow-y-auto p-2"
                role="listbox"
                aria-label="Черга нотаток"
              >
                {inbox.notes.map((note) => {
                  const isSelected = note.key === selectedNote.key;
                  return (
                    <button
                      key={note.key}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => {
                        setSelectedNoteKey(note.key);
                        setNoteSelectedActionIds([]);
                        setNoteReplyText("");
                      }}
                      className={cn(
                        "flex flex-col gap-1 rounded-lg border p-2.5 text-left transition-colors",
                        isSelected
                          ? note.kind === "alert"
                            ? "border-warning/60 bg-warning/10 shadow-xs"
                            : "border-primary/60 bg-card shadow-xs"
                          : "border-transparent hover:bg-secondary/50",
                      )}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="truncate font-semibold text-foreground">
                          {note.roleLabel}
                        </span>
                        <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
                          {formatWaitingAge(note.createdAt, nowMinute)}
                        </span>
                      </div>
                      <div className="line-clamp-2 text-sm leading-snug text-foreground/90">
                        {note.title}
                      </div>
                      <div className="flex items-center gap-1.5 pt-0.5 text-2xs">
                        <span
                          className={cn(
                            "inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-semibold",
                            note.kind === "alert"
                              ? "bg-warning/20 text-warning"
                              : "bg-success/15 text-success",
                          )}
                        >
                          {note.kind === "alert" ? (
                            <AlertTriangleIcon className="size-2.5" />
                          ) : (
                            <CheckIcon className="size-2.5" />
                          )}
                          <span>{note.kind === "alert" ? "Alert" : "Result"}</span>
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Compact suppressed noise disclosure at bottom of queue */}
              <div className="shrink-0 border-t border-border/70 p-2 text-2xs text-muted-foreground">
                <button
                  type="button"
                  onClick={() => setNoiseOpen((prev) => !prev)}
                  className="flex w-full items-center justify-between gap-1.5 rounded px-1.5 py-1 text-left font-medium hover:bg-secondary/50 hover:text-foreground"
                >
                  <span className="truncate">
                    Відфільтровано шуму: {inbox.suppressedNoise.length}
                  </span>
                  {noiseOpen ? (
                    <ChevronDownIcon className="size-3.5 shrink-0" />
                  ) : (
                    <ChevronRightIcon className="size-3.5 shrink-0" />
                  )}
                </button>
                {noiseOpen && suppressedRows.length > 0 ? (
                  <div className="mt-1.5 flex max-h-28 flex-col gap-1 overflow-y-auto px-1.5 font-mono text-3xs">
                    {suppressedRows.map(({ key, entry }) => (
                      <div key={key} className="truncate">
                        · {entry.threadTitle}: {entry.reason}
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>

            {/* Right Note Detail Workspace */}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border/70 bg-card/30 px-5 py-3">
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <span className="max-w-md truncate rounded-md border border-border bg-secondary px-2 py-0.5 text-xs font-semibold">
                    {selectedNote.roleLabel}
                  </span>
                  <span
                    className={cn(
                      "inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-2xs font-semibold",
                      selectedNote.kind === "alert"
                        ? "bg-warning/20 text-warning"
                        : "bg-success/15 text-success",
                    )}
                  >
                    {selectedNote.kind === "alert" ? (
                      <AlertTriangleIcon className="size-3" />
                    ) : (
                      <CheckIcon className="size-3" />
                    )}
                    <span>{selectedNote.kind === "alert" ? "Alert" : "Result"}</span>
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-background/60 px-2 py-0.5 font-mono text-2xs tabular-nums text-muted-foreground">
                    <ClockIcon className="size-3" />
                    {formatWaitingAge(selectedNote.createdAt, nowMinute)}
                  </span>
                  {selectedNote.threadTitle !== selectedNote.roleLabel ? (
                    <span className="min-w-0 truncate text-xs text-muted-foreground">
                      {selectedNote.threadTitle}
                    </span>
                  ) : null}
                </div>

                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() =>
                    openTargetThread(selectedNote.environmentId, selectedNote.threadId)
                  }
                >
                  <span>Відкрити тред</span>
                  <ExternalLinkIcon className="size-3" />
                </Button>
              </div>

              {/* Spacious 2-column OpenUI Note layout: Verdict Callout + @status + @files left, Form("next") right */}
              <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-12 lg:overflow-hidden">
                {/* Left: OpenUI Callout + EntityList + @status + @files */}
                <div className="flex flex-col gap-3.5 border-b border-border/70 p-5 lg:col-span-7 lg:min-h-0 lg:overflow-y-auto lg:border-r lg:border-b-0">
                  {/* OpenUI Verdict Callout */}
                  <div
                    className={cn(
                      "rounded-lg border p-4",
                      selectedNote.kind === "alert"
                        ? "border-warning/40 bg-warning/10"
                        : "border-success/35 bg-success/10",
                    )}
                  >
                    <div className="flex items-start gap-2.5">
                      {selectedNote.kind === "alert" ? (
                        <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-warning" />
                      ) : (
                        <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-success" />
                      )}
                      <div className="min-w-0 flex-1">
                        <h3 className="text-sm font-semibold leading-snug text-foreground">
                          {selectedNote.title}
                        </h3>
                        <p className="mt-1.5 text-sm leading-relaxed text-foreground/90">
                          <InlineCodeText text={selectedNote.body} />
                        </p>
                      </div>
                    </div>

                    {selectedNote.facts.length > 0 ? (
                      <dl className="mt-3.5 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-border/60 pt-3">
                        {selectedNote.facts.map((fact) => (
                          <div key={fact.label} className="min-w-0">
                            <dt className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
                              {fact.label}
                            </dt>
                            <dd className="truncate text-sm font-medium text-foreground">
                              {fact.value}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    ) : null}
                  </div>

                  {/* Exact OpenUI @status card */}
                  <OuiStatusBlock lines={selectedNote.statusLines} />

                  {/* Exact OpenUI folded @files disclosure */}
                  <OuiFilesDisclosure files={selectedNote.files} />
                </div>

                {/* Right: Exact OpenUI Form("next") card */}
                <div className="flex flex-col gap-3 p-5 lg:col-span-5 lg:min-h-0 lg:overflow-y-auto">
                  <div className="rounded-lg border border-border bg-card/50 p-4">
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <h3 className="text-base font-semibold leading-snug text-foreground">
                        Наступні кроки
                      </h3>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        1–{selectedNote.nextActions.length + 1}
                      </span>
                    </div>

                    <div className="flex flex-col gap-0.5">
                      {selectedNote.nextActions.map((action, index) => (
                        <OuiOptionRow
                          key={action.id}
                          index={index}
                          option={action}
                          checked={noteSelectedActionIds.includes(action.id)}
                          onToggle={() => toggleNoteAction(action.id)}
                        />
                      ))}

                      {/* Custom follow-up row aligned with OpenUI options (hotkey N+1 focuses, Enter sends & acks) */}
                      <div
                        onClick={() => noteReplyInputRef.current?.focus()}
                        className={cn(
                          "mt-1.5 flex items-start gap-2.5 rounded-md border px-2.5 py-2 transition-colors focus-within:border-primary/70 focus-within:bg-muted/40",
                          noteReplyText.trim().length > 0
                            ? "border-primary/60 bg-info/10"
                            : "border-border/80 bg-transparent hover:border-foreground/30",
                        )}
                      >
                        <div className="flex h-5.5 shrink-0 items-center gap-2">
                          <span
                            className={cn(
                              "flex size-4 shrink-0 items-center justify-center rounded border text-3xs font-bold",
                              noteReplyText.trim().length > 0
                                ? "border-primary bg-primary text-primary-foreground"
                                : "border-muted-foreground/50",
                            )}
                          >
                            {noteReplyText.trim().length > 0 ? (
                              <CheckIcon className="size-3" strokeWidth={3} />
                            ) : null}
                          </span>
                          <Kbd className="shrink-0">{selectedNote.nextActions.length + 1}</Kbd>
                        </div>
                        <textarea
                          ref={noteReplyInputRef}
                          aria-label={`Швидка репліка в ${selectedNote.roleLabel}`}
                          value={noteReplyText}
                          onChange={(event) => setNoteReplyText(event.target.value)}
                          rows={2}
                          className="w-full min-w-0 flex-1 resize-y bg-transparent text-sm leading-relaxed text-foreground focus:outline-none"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Pinned bottom-right action bar (exact same position as Decisions) */}
              <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border bg-popover/95 px-5 py-3">
                {inbox.notes.length > 1 ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => acknowledgeAllNotes(inbox.notes.map((n) => n.key))}
                  >
                    <span>Змахнути всі ({inbox.notes.length})</span>
                    <Kbd className="ml-0.5">⇧A</Kbd>
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  disabled={sendingKeys.has(selectedNote.key)}
                  onClick={() => void replyAndAckNote(selectedNote)}
                >
                  {noteHasReplyPayload ? (
                    <>
                      <SendIcon className="size-3.5" />
                      <span>Запустити крок</span>
                      <span className="ml-0.5 inline-flex items-center rounded border border-primary-foreground/30 px-1 py-0.5 font-mono text-3xs leading-none">
                        ↵
                      </span>
                    </>
                  ) : (
                    <>
                      <CheckIcon className="size-3.5" />
                      <span>Acknowledge</span>
                      <span className="ml-0.5 inline-flex items-center rounded border border-primary-foreground/30 px-1 py-0.5 font-mono text-3xs leading-none">
                        ↵
                      </span>
                    </>
                  )}
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
