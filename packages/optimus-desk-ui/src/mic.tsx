import { LoaderCircleIcon, MicIcon, SquareIcon, XIcon } from "./hugeicons.tsx";
import { type ReactNode, useEffect } from "react";

import { cn } from "./cn.ts";
import {
  cancelDictation,
  canDeskDictate,
  dictationStore,
  startDictation,
  stopDictation,
} from "./dictation.ts";
import { DeskIconButton } from "./primitives.tsx";
import { useStore } from "./store.ts";

const LEVEL_BARS = [
  { id: "b1", weight: 0.45 },
  { id: "b2", weight: 0.8 },
  { id: "b3", weight: 1 },
  { id: "b4", weight: 0.7 },
  { id: "b5", weight: 0.5 },
] as const;

export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function LevelBars({ level }: { readonly level: number }) {
  return (
    <span aria-hidden="true" className="flex h-5 items-center gap-0.5">
      {LEVEL_BARS.map(({ id, weight }) => {
        const pct = Math.max(18, Math.min(100, Math.round((0.18 + level * weight * 0.82) * 100)));
        return (
          <span
            key={id}
            style={{ height: `${pct}%` }}
            className="w-0.75 rounded-full bg-(--desk-danger) transition-[height] duration-75 motion-reduce:transition-none"
          />
        );
      })}
    </span>
  );
}

export function DictationBar(props: {
  readonly owner: string;
  readonly compact?: boolean;
  readonly className?: string;
}) {
  const state = useStore(dictationStore);
  if (state.owner !== props.owner || state.phase === "idle") return null;
  const btnSize = props.compact ? "size-8 pointer-coarse:size-11" : "size-9 pointer-coarse:size-11";

  if (state.phase === "transcribing") {
    return (
      <div
        role="status"
        data-dictation-state="transcribing"
        className={cn("flex min-w-0 flex-1 items-center gap-2", props.className)}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2 pl-1.5 text-(--desk-ink-2) text-(length:--desk-text-ui)">
          <LoaderCircleIcon className="size-4 shrink-0 animate-spin text-(--desk-info) motion-reduce:animate-none" />
          <span className="truncate">Розпізнаю…</span>
        </span>
        <button
          type="button"
          aria-label="Скасувати розпізнавання"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => cancelDictation(props.owner)}
          className={cn(
            "desk-pressable flex shrink-0 cursor-pointer items-center justify-center rounded-[12px] text-(--desk-ink-2) hover:bg-(--desk-fill-hover) hover:text-(--desk-ink)",
            btnSize,
          )}
        >
          <XIcon className="size-4" />
        </button>
      </div>
    );
  }

  return (
    <div
      role="status"
      data-dictation-state="recording"
      className={cn("flex min-w-0 flex-1 items-center gap-2", props.className)}
    >
      <button
        type="button"
        aria-label="Скасувати запис"
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => cancelDictation(props.owner)}
        className={cn(
          "desk-pressable flex shrink-0 cursor-pointer items-center justify-center rounded-[12px] text-(--desk-ink-2) hover:bg-(--desk-fill-hover) hover:text-(--desk-ink)",
          btnSize,
        )}
      >
        <XIcon className="size-4" />
      </button>
      <span className="flex min-w-0 flex-1 items-center justify-center gap-2.5">
        <span className="size-2 shrink-0 rounded-full bg-(--desk-danger)" />
        <span className="font-medium text-(--desk-ink) text-(length:--desk-text-ui) tabular-nums">
          {formatElapsed(state.elapsedMs)}
        </span>
        <LevelBars level={state.level} />
      </span>
      <button
        type="button"
        aria-label="Зупинити й розпізнати"
        onPointerDown={(event) => event.preventDefault()}
        onClick={stopDictation}
        className={cn(
          "desk-pressable flex shrink-0 cursor-pointer items-center justify-center rounded-full hover:opacity-90",
          btnSize,
          !props.compact && "bg-(--desk-danger) text-(--desk-canvas)",
        )}
      >
        {props.compact ? (
          <span className="flex size-6 items-center justify-center rounded-full bg-(--desk-danger) text-(--desk-canvas)">
            <SquareIcon className="size-2.5 fill-current" />
          </span>
        ) : (
          <SquareIcon className="size-3.5 fill-current" />
        )}
      </button>
    </div>
  );
}

export function MicButton(props: {
  readonly owner: string;
  readonly label: string;
  readonly disabled?: boolean;
  readonly onText: (text: string) => void;
  readonly className?: string;
}) {
  const state = useStore(dictationStore);
  if (!canDeskDictate()) return null;
  const busyOther = state.phase !== "idle" && state.owner !== props.owner;
  return (
    <DeskIconButton
      data-mic-button={props.owner}
      aria-label={props.label}
      disabled={props.disabled || busyOther}
      onPointerDown={(event) => event.preventDefault()}
      onClick={() => void startDictation(props.owner, props.onText)}
      className={props.className}
    >
      <MicIcon className="size-4.5" />
    </DeskIconButton>
  );
}

export function CardVoiceBar(props: {
  readonly owner: string;
  readonly active?: boolean;
  readonly leading?: ReactNode;
  readonly trailing?: ReactNode;
  readonly className?: string;
  readonly onBeforeStart?: () => void;
  readonly onText: (text: string) => void;
}) {
  const state = useStore(dictationStore);
  const active = props.active ?? true;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops active microphone capture when the card bar becomes inactive
  useEffect(() => {
    if (!active) cancelDictation(props.owner);
  }, [active, props.owner]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases microphone capture on unmount
  useEffect(() => () => cancelDictation(props.owner), [props.owner]);

  const voiceAvailable = canDeskDictate();
  if (!voiceAvailable && !props.leading && !props.trailing) return null;
  const isMine = state.owner === props.owner && state.phase !== "idle";
  const busyOther = state.phase !== "idle" && state.owner !== props.owner;

  return (
    <div
      data-card-voice-bar={props.owner}
      className={cn(
        "flex min-h-12 items-center gap-1.5 border-(--desk-line-subtle) border-t px-2.5 py-0.5 md:min-h-11 md:px-3 md:py-1.5",
        props.className,
      )}
    >
      {isMine ? (
        <DictationBar owner={props.owner} compact />
      ) : (
        <>
          <div className="flex shrink-0 items-center gap-1">
            {props.leading}
            {voiceAvailable ? (
              <button
                type="button"
                data-mic-button={props.owner}
                aria-label="Надиктувати коментар голосом"
                disabled={busyOther}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => {
                  props.onBeforeStart?.();
                  void startDictation(props.owner, props.onText);
                }}
                className="desk-pressable flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[13px] text-(--desk-ink-2) hover:bg-(--desk-fill-hover) hover:text-(--desk-ink) disabled:cursor-default disabled:opacity-40 pointer-coarse:size-11"
              >
                <MicIcon className="size-4" />
              </button>
            ) : null}
          </div>
          {props.trailing ? (
            <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5 overflow-hidden">
              {props.trailing}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
