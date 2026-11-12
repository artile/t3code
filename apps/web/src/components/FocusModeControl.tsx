import { useAtomValue } from "@effect/atom-react";
import { useEffect, useRef, useState } from "react";

import { isElectron } from "../env";
import { resolveShortcutCommand } from "../keybindings";
import { isTerminalFocused } from "../lib/terminalFocus";
import { primaryServerKeybindingsAtom } from "../state/server";

/**
 * Fork: focus mode. Its shortcut (Mod+D by default) hides the sidebar, the thread header,
 * the composer, the right panel, the turn rail and the macOS window buttons, and narrows the
 * conversation to about two thirds of the window. The same shortcut or Esc shows them again.
 * The CSS in index.css reads `html[data-focus-mode]`.
 */
export function FocusModeControl() {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const [active, setActive] = useState(false);
  const mounted = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors focus mode on the root element so CSS can hide the shell
  useEffect(() => {
    document.documentElement.toggleAttribute("data-focus-mode", active);
    void window.desktopBridge?.setWindowButtonsVisible?.(!active);
    return () => {
      document.documentElement.removeAttribute("data-focus-mode");
      if (active) void window.desktopBridge?.setWindowButtonsVisible?.(true);
    };
  }, [active]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves DOM focus after the shell shows or hides
  useEffect(() => {
    // Hiding the composer drops focus onto the conversation area, which then draws the
    // keyboard-focus ring. Clear that mark; on leaving, give the composer its caret back.
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    const frame = requestAnimationFrame(() => {
      document
        .querySelectorAll("[data-workspace-keyboard-focus]")
        .forEach((element) => element.removeAttribute("data-workspace-keyboard-focus"));
      if (!active) {
        document
          .querySelector<HTMLElement>('[data-chat-composer-overlay] [contenteditable="true"]')
          ?.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [active]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window keydown listener for the focus mode shortcut
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.target instanceof HTMLElement && event.target.closest("[data-keybinding-capture]"))
        return;
      const command = resolveShortcutCommand(event, keybindings, {
        context: { terminalFocus: isTerminalFocused() },
      });
      if (command === "view.focusMode") {
        event.preventDefault();
        event.stopPropagation();
        setActive((value) => !value);
        return;
      }
      if (
        event.key === "Escape" &&
        document.documentElement.hasAttribute("data-focus-mode") &&
        document.querySelector('[role="dialog"],[role="menu"],[role="listbox"]') === null
      ) {
        setActive(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [keybindings]);

  if (!active || !isElectron) return null;
  return <div aria-hidden className="focus-mode-drag-strip drag-region fixed inset-x-0 top-0 z-30" />;
}
