import { useAtomValue } from "@effect/atom-react";
import { useEffect, useState } from "react";

import { resolveShortcutCommand, shortcutLabelForCommand } from "../keybindings";
import { isTerminalFocused } from "../lib/terminalFocus";
import { primaryServerKeybindingsAtom } from "../state/server";

/**
 * Fork: focus mode. Its shortcut (Mod+D by default) hides the sidebar, the thread header,
 * the composer and the right panel, so only the conversation stays. The same shortcut or
 * Esc shows them again. The CSS in index.css reads `html[data-focus-mode]`.
 */
export function FocusModeControl() {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const [active, setActive] = useState(false);
  const label = shortcutLabelForCommand(keybindings, "view.focusMode") ?? "⌘D";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors focus mode on the root element so CSS can hide the shell
  useEffect(() => {
    document.documentElement.toggleAttribute("data-focus-mode", active);
    return () => document.documentElement.removeAttribute("data-focus-mode");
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

  if (!active) return null;
  return (
    <div
      aria-live="polite"
      className="focus-mode-hint pointer-events-none fixed top-3 right-3 z-50 rounded-full border border-border bg-popover px-3 py-1 text-muted-foreground text-xs shadow-sm"
    >
      Режим фокусу · {label} або Esc — вийти
    </div>
  );
}
