import { useAtomValue } from "@effect/atom-react";
import { useEffect } from "react";

import { resolveShortcutCommand } from "../keybindings";
import { isTerminalFocused } from "../lib/terminalFocus";
import { primaryServerKeybindingsAtom } from "../state/server";

/**
 * Fork: the right panel's own shortcut also closes it while focus sits in the panel. The chat
 * handler treats any focus in the panel as preview focus and skips the shortcut; only a real
 * page (webview) keeps Mod+R for refresh.
 */
export function RightPanelToggleControl() {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window keydown listener for the right panel toggle inside the panel
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const active = document.activeElement;
      if (!(active instanceof HTMLElement) || active.tagName.toLowerCase() === "webview") return;
      if (!active.closest('[data-workspace-area="panel"]')) return;
      const command = resolveShortcutCommand(event, keybindings, {
        context: { terminalFocus: isTerminalFocused(), previewFocus: false },
      });
      if (command !== "rightPanel.toggle") return;
      const toggle = document.querySelector<HTMLElement>("[data-right-panel-toggle]");
      if (!toggle) return;
      event.preventDefault();
      event.stopPropagation();
      toggle.click();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [keybindings]);
  return null;
}
