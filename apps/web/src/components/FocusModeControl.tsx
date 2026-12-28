import { useAtomValue } from "@effect/atom-react";
import { useEffect, useRef, useState } from "react";

import { isElectron } from "../env";
import { resolveShortcutCommand } from "../keybindings";
import { isTerminalFocused } from "../lib/terminalFocus";
import { setWindowButtonsHiddenBy } from "../lib/windowButtons";
import { primaryServerKeybindingsAtom } from "../state/server";

/**
 * Mod+D keeps the conversation and a compact prompt, fills the screen, and mutes notifications;
 * Escape restores the shell.
 */
export function FocusModeControl() {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const [active, setActive] = useState(false);
  const mounted = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors focus mode on the root element so CSS can hide the shell
  useEffect(() => {
    document.documentElement.toggleAttribute("data-focus-mode", active);
    setWindowButtonsHiddenBy("focus", active);
    return () => {
      document.documentElement.removeAttribute("data-focus-mode");
      if (active) setWindowButtonsHiddenBy("focus", false);
    };
  }, [active]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fills the screen while focus mode is on
  useEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    // A window that is already fullscreen stays so; only a fullscreen this mode asked for ends with it.
    const owned =
      document.fullscreenElement === null && typeof root.requestFullscreen === "function";
    if (owned) void root.requestFullscreen().catch(() => undefined);
    const onFullscreenChange = () => {
      // Leaving fullscreen some other way (Escape, the green button) also leaves focus mode.
      if (owned && document.fullscreenElement === null) setActive(false);
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      if (owned && document.fullscreenElement === root)
        void document.exitFullscreen().catch(() => undefined);
    };
  }, [active]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves DOM focus after the shell shows or hides
  useEffect(() => {
    // Keep the caret in the same editor as its surrounding controls change.
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    const frame = requestAnimationFrame(() => {
      document
        .querySelectorAll("[data-workspace-keyboard-focus]")
        .forEach((element) => element.removeAttribute("data-workspace-keyboard-focus"));
      const editor = document.querySelector<HTMLElement>(
        '[data-chat-composer-overlay] [contenteditable="true"]',
      );
      if (active || document.activeElement !== editor) editor?.focus({ preventScroll: true });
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
  return (
    <div aria-hidden className="focus-mode-drag-strip drag-region fixed inset-x-0 top-0 z-30" />
  );
}
