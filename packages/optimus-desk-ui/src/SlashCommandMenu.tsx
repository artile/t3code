import { type KeyboardEvent, useId, useMemo, useState } from "react";

import { cn } from "./cn.ts";
import {
  applyDeskSlashSelection,
  type DeskSlashMenuItem,
  resolveDeskSlashMenu,
} from "./slashSkills.ts";
import type { DeskSlashCatalog } from "./types.ts";

export interface UseSlashCommandMenuOptions {
  readonly text: string;
  readonly cursor: number;
  readonly catalog: DeskSlashCatalog | null | undefined;
  readonly enabled?: boolean;
  readonly onApply: (next: { readonly text: string; readonly cursor: number }) => void;
}

export interface SlashCommandMenuController {
  readonly open: boolean;
  readonly items: readonly DeskSlashMenuItem[];
  readonly loading: boolean;
  readonly activeIndex: number;
  readonly listboxId: string;
  readonly setActiveIndex: (index: number) => void;
  readonly selectItem: (item: DeskSlashMenuItem) => void;
  readonly dismiss: () => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLElement>) => boolean;
}

export function useSlashCommandMenu(
  options: UseSlashCommandMenuOptions,
): SlashCommandMenuController {
  const { text, cursor, catalog, enabled = true, onApply } = options;
  const listboxId = useId();

  const resolved = useMemo(
    () => (enabled ? resolveDeskSlashMenu(text, cursor, catalog) : null),
    [enabled, text, cursor, catalog],
  );

  const triggerKey = resolved
    ? `${resolved.trigger.kind}:${resolved.trigger.rangeStart}:${resolved.trigger.rangeEnd}:${resolved.trigger.query}`
    : "";

  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [selectionState, setSelectionState] = useState<{
    readonly triggerKey: string;
    readonly index: number;
  }>({ triggerKey: "", index: 0 });

  const open =
    resolved !== null &&
    dismissedKey !== triggerKey &&
    (resolved.items.length > 0 || resolved.loading);

  const items = open ? resolved.items : [];
  const loading = open ? resolved.loading : false;

  const activeIndex =
    items.length === 0
      ? 0
      : selectionState.triggerKey === triggerKey
        ? Math.max(0, Math.min(selectionState.index, items.length - 1))
        : 0;

  const setActiveIndex = (index: number) => {
    setSelectionState({ triggerKey, index });
  };

  const dismiss = () => {
    if (triggerKey) setDismissedKey(triggerKey);
  };

  const selectItem = (item: DeskSlashMenuItem) => {
    if (!resolved) return;
    setDismissedKey(null);
    onApply(applyDeskSlashSelection(text, resolved.trigger, item));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): boolean => {
    if (!open || event.nativeEvent.isComposing) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      dismiss();
      return true;
    }
    if (items.length === 0) return false;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((activeIndex + 1) % items.length);
      return true;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((activeIndex - 1 + items.length) % items.length);
      return true;
    }
    if (
      (event.key === "Enter" || event.key === "Tab") &&
      !event.shiftKey &&
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey
    ) {
      const picked = items[activeIndex];
      if (!picked) return false;
      event.preventDefault();
      selectItem(picked);
      return true;
    }
    return false;
  };

  return {
    open,
    items,
    loading,
    activeIndex,
    listboxId,
    setActiveIndex,
    selectItem,
    dismiss,
    onKeyDown,
  };
}

export function SlashCommandMenu(props: {
  readonly controller: SlashCommandMenuController;
  readonly className?: string;
}) {
  const { controller } = props;
  if (!controller.open) return null;

  return (
    <div
      id={controller.listboxId}
      role="listbox"
      aria-label="Команди та скіли"
      className={cn(
        "absolute right-0 bottom-full left-0 z-40 mb-1.5 max-h-64 overflow-y-auto overscroll-contain rounded-(--desk-r-panel) border border-(--desk-line) bg-(--desk-raised) p-1 text-(--desk-ink) shadow-(--desk-shadow-raised)",
        props.className,
      )}
    >
      {controller.items.length === 0 && controller.loading ? (
        <p className="px-3 py-2 text-(--desk-ink-2) text-(length:--desk-text-ui)">
          Завантажую команди й скіли…
        </p>
      ) : (
        controller.items.map((item, index) => {
          const active = index === controller.activeIndex;
          const badge = item.type === "slash-command" ? "команда" : (item.scope ?? "скіл");
          return (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={active}
              ref={(node) => {
                if (active) node?.scrollIntoView({ block: "nearest" });
              }}
              onMouseEnter={() => controller.setActiveIndex(index)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => controller.selectItem(item)}
              className={cn(
                "flex w-full cursor-pointer items-center gap-2 rounded-[14px] px-3 py-2 text-left text-(length:--desk-text-ui) pointer-coarse:min-h-11",
                active && "bg-(--desk-subtle)",
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="truncate font-medium font-mono text-xs">{item.label}</span>
                  {item.type === "slash-command" && item.hint ? (
                    <span className="truncate text-(--desk-ink-3) text-2xs">{item.hint}</span>
                  ) : null}
                  {item.type === "skill" && item.displayName !== item.name ? (
                    <span className="truncate text-(--desk-ink-2) text-xs">{item.displayName}</span>
                  ) : null}
                </span>
                {item.description ? (
                  <span className="mt-0.5 block truncate text-(--desk-ink-2) text-xs">
                    {item.description}
                  </span>
                ) : null}
              </span>
              <span data-tone="current" className="desk-pill">
                {badge}
              </span>
            </button>
          );
        })
      )}
    </div>
  );
}
