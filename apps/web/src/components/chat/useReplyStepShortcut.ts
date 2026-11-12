import { useAtomValue } from "@effect/atom-react";
import type { LegendListRef } from "@legendapp/list/react";
import { useEffect, useRef } from "react";

import { resolveShortcutCommand } from "~/keybindings";
import { isTerminalFocused } from "~/lib/terminalFocus";
import { primaryServerKeybindingsAtom } from "~/state/server";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { replyStartIndices } from "./useReplyReading";

const SLACK_PX = 40;
/** scrollToIndex puts a reply start this far below the top; positions are read from this line. */
const VIEW_OFFSET_PX = 24;

function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if ((overflow === "auto" || overflow === "scroll") && node.scrollHeight > node.clientHeight)
      return node;
  }
  return null;
}

function hasTypedText(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)
    return target.value.length > 0;
  return target.isContentEditable && (target.textContent ?? "").trim().length > 0;
}

/**
 * Fork: Cmd+Up / Cmd+Down scroll to the start of the previous / next agent reply. In a
 * field with text, the keys keep their text meaning (start / end of the text).
 */
export function useReplyStepShortcut(input: {
  rows: ReadonlyArray<MessagesTimelineRow>;
  listRef: React.RefObject<LegendListRef | null>;
  onNavigate: () => void;
}) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const latest = useRef(input);
  latest.current = input;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window keydown listener for reply stepping
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || hasTypedText(event.target)) return;
      const command = resolveShortcutCommand(event, keybindings, {
        context: { terminalFocus: isTerminalFocused() },
      });
      if (command !== "thread.previousReply" && command !== "thread.nextReply") return;
      const { rows, listRef, onNavigate } = latest.current;
      const starts = replyStartIndices(rows);
      const rendered = [...document.querySelectorAll<HTMLElement>("[data-timeline-row-id]")];
      const first = rendered[0];
      const scroller = first ? scrollParent(first) : null;
      if (!scroller || starts.length === 0) return;
      const top = scroller.getBoundingClientRect().top + VIEW_OFFSET_PX;
      const indexById = new Map(rows.map((row, index) => [row.id, index]));
      // The current row is the first one that reaches below the reading line (the top plus
      // the scroll offset), so a reply start that was just scrolled to counts as current.
      let current = -1;
      let currentTop = 0;
      for (const element of rendered) {
        const rect = element.getBoundingClientRect();
        const index = indexById.get(element.dataset.timelineRowId ?? "");
        if (index === undefined || rect.bottom <= top + 8) continue;
        if (current === -1 || index < current) {
          current = index;
          currentTop = rect.top - top;
        }
      }
      const target =
        command === "thread.nextReply"
          ? starts.find((s) => s > current || (s === current && currentTop > SLACK_PX))
          : starts.findLast((s) => s < current || (s === current && currentTop < -SLACK_PX));
      event.preventDefault();
      event.stopPropagation();
      if (target === undefined) return;
      onNavigate();
      void listRef.current?.scrollToIndex({
        index: target,
        animated: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        viewOffset: VIEW_OFFSET_PX,
      });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [keybindings]);
}
