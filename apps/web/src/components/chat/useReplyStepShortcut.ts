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

let audio: AudioContext | null = null;

/** A short low "bonk", like the system alert: the step had nowhere to go. */
function playEdgeSound() {
  try {
    audio ??= new AudioContext();
    const now = audio.currentTime;
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.18, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
    gain.connect(audio.destination);
    const tone = audio.createOscillator();
    tone.type = "triangle";
    tone.frequency.setValueAtTime(220, now);
    tone.frequency.exponentialRampToValueAtTime(140, now + 0.15);
    tone.connect(gain);
    tone.start(now);
    tone.stop(now + 0.17);
  } catch {
    // No audio output: the bounce alone still shows the edge.
  }
}

/** The list pushes a few pixels the way the reader tried to go and springs back. */
function bounce(element: HTMLElement, direction: 1 | -1) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const offset = `${direction * -14}px`;
  element.animate(
    [
      { transform: "translateY(0)" },
      { transform: `translateY(${offset})`, offset: 0.35 },
      { transform: "translateY(0)" },
    ],
    { duration: 260, easing: "cubic-bezier(0.2, 0.8, 0.3, 1)" },
  );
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
      const down = command === "thread.nextReply";
      const atEdge = down
        ? scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4
        : scroller.scrollTop <= 4;
      let target = down
        ? starts.find((s) => s > current || (s === current && currentTop > SLACK_PX))
        : starts.findLast((s) => s < current || (s === current && currentTop < -SLACK_PX));
      // At the very end the last reply can sit on screen below the reading line: the list
      // cannot move to it, so that counts as no step.
      if (target !== undefined && atEdge) target = undefined;
      event.preventDefault();
      event.stopPropagation();
      if (target === undefined) {
        if (!atEdge) {
          // No reply further that way, but the list still moves: go to its end first.
          onNavigate();
          const animated = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          if (down) void listRef.current?.scrollToEnd({ animated });
          else void listRef.current?.scrollToOffset({ offset: 0, animated });
          return;
        }
        playEdgeSound();
        bounce(scroller, down ? 1 : -1);
        return;
      }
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
