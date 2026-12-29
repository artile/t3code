import { LayersIcon, PhoneIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { cn } from "./cn.ts";
import { OptimusHeadIcon } from "./icons.tsx";
import { Lightbox } from "./lightbox.tsx";
import { useStore, wideStore } from "./store.ts";
import { Toaster } from "./toast.tsx";
import type { DeskView } from "./types.ts";

const ALL_TABS = [
  ["cards", "Картки", LayersIcon],
  ["chat", "Optimus", OptimusHeadIcon],
  ["call", "Подзвонити", PhoneIcon],
] as const;

/** Keeps visited panels mounted so tab switches preserve scroll state and OUI iframes. */
function DeskPanel(props: {
  readonly view: DeskView;
  readonly now: DeskView;
  readonly label: string;
  readonly children: ReactNode | ((visible: boolean) => ReactNode);
}) {
  const visible = props.view === props.now;
  const [opened, setOpened] = useState(visible);
  if (visible && !opened) setOpened(true);
  return (
    <section
      role="tabpanel"
      aria-label={props.label}
      inert={!visible}
      className={cn("absolute inset-0 flex flex-col", !visible && "invisible")}
    >
      {opened
        ? typeof props.children === "function"
          ? props.children(visible)
          : props.children
        : null}
    </section>
  );
}

export interface OptimusDeskShellProps {
  readonly view: DeskView;
  readonly onViewChange: (view: DeskView) => void;
  readonly cardCount: number;
  readonly optimusRunning?: boolean | undefined;
  readonly showCallTab?: boolean | undefined;
  readonly headerLeading?: ReactNode | undefined;
  readonly headerTrailing?: ReactNode | undefined;
  readonly headerClassName?: string | undefined;
  readonly news?: string | undefined;
  readonly callBar?: ReactNode | undefined;
  readonly panels: {
    readonly cards: ReactNode | ((visible: boolean) => ReactNode);
    readonly chat: ReactNode | ((visible: boolean) => ReactNode);
    readonly call?: ReactNode | ((visible: boolean) => ReactNode) | undefined;
  };
  readonly help?: ReactNode | undefined;
  readonly className?: string | undefined;
  readonly includeOverlays?: boolean | undefined;
}

export function OptimusDeskShell(props: OptimusDeskShellProps) {
  const {
    view,
    onViewChange,
    cardCount,
    optimusRunning = false,
    showCallTab = false,
    news,
    includeOverlays = true,
  } = props;
  const wide = useStore(wideStore);
  const tabs = showCallTab ? ALL_TABS : ALL_TABS.slice(0, 2);

  return (
    <div
      className={cn(
        "flex h-dvh flex-col bg-background pt-safe pr-safe pl-safe text-foreground",
        props.className,
      )}
    >
      <header
        className={cn(
          "flex h-13 shrink-0 items-center gap-2 border-border border-b px-1.5 md:h-12 md:px-3",
          props.headerClassName,
        )}
      >
        {props.headerLeading}
        <nav role="tablist" aria-label="Вигляди" className="flex min-w-0 flex-1 gap-1 md:flex-none">
          {tabs.map(([name, label, Icon]) => {
            const isOptimus = name === "chat";
            return (
              <button
                key={name}
                type="button"
                role="tab"
                aria-selected={view === name}
                aria-label={label}
                onClick={() => onViewChange(name)}
                className={cn(
                  "flex h-11 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 transition-colors md:h-8 md:w-14 md:flex-none md:px-2.5",
                  view === name
                    ? "bg-foreground/10 text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className={cn("shrink-0", isOptimus ? "size-5.5" : "size-5")} />
                {name === "cards" && cardCount > 0 ? (
                  <span className="shrink-0 rounded-full bg-primary px-1.5 font-medium text-2xs text-primary-foreground leading-4.5 tabular-nums">
                    {cardCount}
                  </span>
                ) : null}
                {name === "chat" && optimusRunning ? (
                  <span
                    role="img"
                    aria-label="Працює"
                    className="size-1.5 shrink-0 rounded-full bg-info"
                  />
                ) : null}
              </button>
            );
          })}
        </nav>
        {news && wide ? (
          <p
            role="status"
            className="min-w-0 flex-1 truncate text-right text-muted-foreground text-xs"
          >
            {news}
          </p>
        ) : wide ? (
          <span className="flex-1" />
        ) : null}
        {props.headerTrailing}
      </header>
      {news && !wide ? (
        <p
          role="status"
          className="shrink-0 border-border border-b bg-card px-3 py-1.5 text-center text-muted-foreground text-xs"
        >
          {news}
        </p>
      ) : null}
      {view === "call" ? null : props.callBar}
      <main className="relative min-h-0 flex-1">
        <DeskPanel view="cards" now={view} label="Картки">
          {props.panels.cards}
        </DeskPanel>
        <DeskPanel view="chat" now={view} label="Optimus">
          {props.panels.chat}
        </DeskPanel>
        {showCallTab && props.panels.call ? (
          <DeskPanel view="call" now={view} label="Подзвонити">
            {props.panels.call}
          </DeskPanel>
        ) : null}
      </main>
      {includeOverlays ? (
        <>
          <Toaster />
          <Lightbox />
        </>
      ) : null}
      {props.help}
    </div>
  );
}
