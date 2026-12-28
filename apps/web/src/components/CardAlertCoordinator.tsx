/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork card alerts are intentionally authored in Ukrainian */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { CircleAlertIcon, CircleCheckIcon, MessageCircleQuestionIcon } from "lucide-react";

import {
  cardStackAtom,
  composingAtom,
  openCardStack,
  shownStackKeyAtom,
} from "../cosmos/cardStack";
import { decisionOverlayOpenAtom } from "../cosmos/cosmosDecisions";
import { getClientSettings } from "../hooks/useSettings";
import { isFocusModeActive } from "../lib/focusMode";
import { environmentSummaries } from "../state/presentation";
import { primaryServerSettingsAtom } from "../state/server";
import { environmentShell } from "../state/shell";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
  setNotificationBadge,
} from "../threadNotifications";
import { isThreadPopoutFocused } from "../threadPopoutStore";
import { cardAlertOf, createCardAlertGate, isCardOnScreen } from "./CardAlertCoordinator.logic";
import { toastManager } from "./ui/toast";

type ToastId = ReturnType<typeof toastManager.add>;

/**
 * Fork: a sound, a toast, a system notification and the Dock badge all mean one thing, that a new
 * card waits in Highlight mode. Cards are the only source, so no turn, agent or thread can ring
 * without one. The server decides the same for the phone (AgentAwarenessRelay).
 */
export function startCardAlerts(
  registry: AtomRegistry.AtomRegistry,
  openThread: () => { readonly environmentId?: string; readonly threadId?: string },
): () => void {
  const shown = new Map<Notification, ReadonlyArray<string>>();
  const toasts = new Map<ToastId, ReadonlyArray<string>>();
  let badged: ReadonlyArray<string> = [];
  let sequence = 0;

  const setBadge = (keys: ReadonlyArray<string>) => {
    const changed = keys.length !== badged.length;
    badged = keys;
    if (changed) setNotificationBadge(keys.length);
  };
  const isLooking = () => document.visibilityState === "visible" && document.hasFocus();
  const open = (keys: ReadonlyArray<string>) => {
    const waiting = new Set(registry.get(cardStackAtom).waiting.map((item) => item.key));
    openCardStack(keys.find((key) => waiting.has(key)) ?? null);
  };

  const ring = (keys: ReadonlyArray<string>) => {
    if (!registry.get(primaryServerSettingsAtom).notifyForCardsOnly) return;
    // Focus mode (Mod+D) shows no toast, OS notification or sound.
    if (isFocusModeActive()) return;
    const looking = isLooking();
    const highlightOpen = registry.get(decisionOverlayOpenAtom);
    const view = {
      looking,
      highlightOpen,
      shownKey: registry.get(composingAtom) ? null : registry.get(shownStackKeyAtom),
      openThread: openThread(),
    };
    const alert = cardAlertOf(
      registry
        .get(cardStackAtom)
        .waiting.filter(
          (item) =>
            keys.includes(item.key) && !isCardOnScreen(item, view) && !isThreadPopoutFocused(item),
        ),
    );
    if (alert === null) return;
    const { notificationMode, inAppNotificationsEnabled } = getClientSettings();
    if (hasNotificationSound(notificationMode)) {
      void playNotificationSound(alert.asks ? "input" : "completion", () =>
        hasNotificationSound(getClientSettings().notificationMode),
      );
    }
    if (looking) {
      // Highlight mode lists the card itself.
      if (!inAppNotificationsEnabled || highlightOpen) return;
      const Icon = !alert.asks
        ? CircleCheckIcon
        : alert.kind === "alert"
          ? CircleAlertIcon
          : MessageCircleQuestionIcon;
      const toastId: ToastId = toastManager.add({
        onRemove: (): void => void toasts.delete(toastId),
        type: alert.asks ? "warning" : "success",
        title: alert.title,
        description: alert.body,
        data: { hideCopyButton: true, leadingIcon: <Icon aria-hidden className="size-4" /> },
        actionProps: {
          children: alert.keys.length === 1 ? "Відкрити картку" : "Відкрити картки",
          onClick: () => {
            toastManager.close(toastId);
            open(alert.keys);
          },
        },
      });
      toasts.set(toastId, alert.keys);
      return;
    }
    if (
      !hasDesktopNotifications(notificationMode) ||
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    )
      return;
    try {
      const notification = new Notification(alert.title, {
        body: alert.body,
        // Closing one banner must not withdraw the next with the same native ID.
        tag: `cards-${(sequence += 1)}`,
        silent: true,
      });
      shown.set(notification, alert.keys);
      setBadge([...new Set([...badged, ...alert.keys])]);
      notification.addEventListener("close", () => shown.delete(notification));
      notification.addEventListener("click", () => {
        notification.close();
        shown.delete(notification);
        window.focus();
        void window.desktopBridge?.revealWindow().catch(() => undefined);
        open(alert.keys);
      });
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
    }
  };

  const gate = createCardAlertGate(ring);
  const look = () => {
    const { waiting, aside } = registry.get(cardStackAtom);
    const items = [...waiting, ...aside];
    const environmentIds: ReadonlyArray<EnvironmentId> = registry.get(
      environmentSummaries.environmentIdsAtom,
    );
    gate.retain(new Set(environmentIds));
    for (const environmentId of environmentIds) {
      const shell = registry.get(environmentShell.stateValueAtom(environmentId));
      if (shell.status !== "live" || Option.isNone(shell.snapshot)) continue;
      gate.look(environmentId, items, Date.now());
    }
    // What the reader answered on another device needs no banner here.
    const live = new Set(waiting.map((item) => item.key));
    const gone = (keys: ReadonlyArray<string>) => !keys.some((key) => live.has(key));
    for (const [notification, keys] of shown) {
      if (!gone(keys)) continue;
      notification.close();
      shown.delete(notification);
    }
    for (const [toastId, keys] of toasts) if (gone(keys)) toastManager.close(toastId);
    setBadge(badged.filter((key) => live.has(key)));
  };

  const watched = new Map<EnvironmentId, () => void>();
  const syncEnvironments = () => {
    const ids = new Set(registry.get(environmentSummaries.environmentIdsAtom));
    for (const [id, unsubscribe] of watched) {
      if (ids.has(id)) continue;
      unsubscribe();
      watched.delete(id);
    }
    for (const id of ids) {
      if (!watched.has(id))
        watched.set(id, registry.subscribe(environmentShell.stateValueAtom(id), look));
    }
    look();
  };
  const clearBadge = () => setBadge([]);
  const stops = [
    // Keeps the setting at hand; read alone, it would fall back to its default.
    registry.mount(primaryServerSettingsAtom),
    registry.subscribe(environmentSummaries.environmentIdsAtom, syncEnvironments),
    registry.subscribe(cardStackAtom, look),
    window.desktopBridge?.onNotificationBadgeClear(clearBadge),
  ];
  window.addEventListener("focus", clearBadge);
  syncEnvironments();

  return () => {
    for (const stop of stops) stop?.();
    for (const unsubscribe of watched.values()) unsubscribe();
    window.removeEventListener("focus", clearBadge);
    gate.clear();
    for (const notification of shown.keys()) notification.close();
    for (const toastId of toasts.keys()) toastManager.close(toastId);
    clearBadge();
  };
}
