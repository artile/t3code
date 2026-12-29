import { LayersIcon, PhoneIcon } from "lucide-react";
import { Component, lazy, type ReactNode, Suspense, useEffect, useState } from "react";

import { CallBar } from "./call/bar.tsx";
import { Cards } from "./cards.tsx";
import { Chat } from "./chat.tsx";
import { cn } from "./cn.ts";
import {
  asideStore,
  chatStore,
  deskStateStore,
  goTo,
  onlineStore,
  type View,
  viewStore,
} from "./desk.ts";
import { Help } from "./help.tsx";
import { Lightbox } from "./lightbox.tsx";
import { leftKeys, parcelsStore, slowStore } from "./outbox.ts";
import { useLate, useStore, wideStore } from "./store.ts";
import { Toaster } from "./toast.tsx";

const CallView = lazy(() => import("./call/view.tsx"));

/** Iconic Optimus Prime helmet silhouette for the center Optimus tab. */
function OptimusHeadIcon({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      {/* Ear antennae */}
      <path d="M4.5 5v6M19.5 5v6" />
      {/* Helmet outer crown + cheek armor */}
      <path d="M6.5 7.5 10 4.5h4l3.5 3V14l-2 5.5H8.5L6.5 14V7.5Z" />
      {/* Central forehead crest */}
      <path d="M10.5 4.5V9.5h3V4.5" />
      {/* Eyes / visor */}
      <path d="M8.5 11.2h2.2M13.3 11.2h2.2" strokeWidth="2.1" />
      {/* Battle faceplate */}
      <path d="M8.5 14.5 12 13.3l3.5 1.2v3.2L12 19.5l-3.5-1.8v-3.2Z" />
    </svg>
  );
}

const TABS = [
  ["cards", "Картки", LayersIcon],
  ["chat", "Optimus", OptimusHeadIcon],
  ["call", "Подзвонити", PhoneIcon],
] as const;

function useNews() {
  const online = useStore(onlineStore);
  const slow = useStore(slowStore);
  const parcels = useStore(parcelsStore);
  const late = useLate(!online);
  const waiting = parcels.filter((parcel) => slow.includes(parcel.requestId));
  const lost = late ? "Немає зв'язку, пробую ще." : "";
  if (waiting.length === 0) return lost;
  const [parcel] = waiting;
  const words =
    waiting.length > 1
      ? `Чекають на зв'язок: ${waiting.length}, дійдуть самі.`
      : parcel!.kind === "chat"
        ? "Повідомлення чекає на зв'язок, дійде саме."
        : `Відповідь у «${parcel!.label}» чекає на зв'язок, дійде сама.`;
  return lost ? `Немає зв'язку. ${words}` : words;
}

function useCount() {
  const state = useStore(deskStateStore);
  const parcels = useStore(parcelsStore);
  const aside = useStore(asideStore);
  const left = leftKeys(parcels);
  return (state?.cards ?? []).filter((card) => !left.has(card.key) && !aside.includes(card.key))
    .length;
}

/** Every view stays mounted, so its place and its frames last through a switch. */
function Panel(props: {
  readonly view: View;
  readonly now: View;
  readonly children: (visible: boolean) => ReactNode;
}) {
  const visible = props.view === props.now;
  const [opened, setOpened] = useState(visible);
  if (visible && !opened) setOpened(true);
  return (
    <section
      role="tabpanel"
      aria-label={TABS.find(([view]) => view === props.view)![1]}
      inert={!visible}
      className={cn("absolute inset-0 flex flex-col", !visible && "invisible")}
    >
      {opened ? props.children(visible) : null}
    </section>
  );
}

export function App() {
  const view = useStore(viewStore);
  const count = useCount();
  const running = useStore(chatStore)?.running === true;
  const news = useNews();
  const wide = useStore(wideStore);
  useEffect(() => {
    document.title = count > 0 ? `(${count}) Optimus` : "Optimus";
    const badge = count > 0 ? navigator.setAppBadge?.(count) : navigator.clearAppBadge?.();
    badge?.catch(() => {});
  }, [count]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.metaKey || event.shiftKey || event.altKey || event.code !== "KeyG") return;
      event.preventDefault();
      if (!event.repeat) goTo(viewStore.get() === "cards" ? "chat" : "cards");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="flex h-dvh flex-col bg-background pt-safe pr-safe pl-safe text-foreground">
      <header className="flex h-13 shrink-0 items-center gap-2 border-border border-b px-1.5 md:h-12 md:px-3">
        <nav role="tablist" aria-label="Вигляди" className="flex min-w-0 flex-1 gap-1 md:flex-none">
          {TABS.map(([name, label, Icon]) => {
            const iconOnly = name === "chat";
            return (
              <button
                key={name}
                type="button"
                role="tab"
                aria-selected={view === name}
                aria-label={iconOnly ? label : undefined}
                title={iconOnly ? label : undefined}
                onClick={() => goTo(name)}
                className={cn(
                  "flex h-11 min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg text-sm transition-colors md:h-8 md:flex-none md:px-3",
                  iconOnly ? "shrink-0 px-4" : "flex-1 px-2",
                  view === name
                    ? "bg-foreground/8 font-medium"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className={cn("shrink-0", iconOnly ? "size-6" : "size-4")} />
                {iconOnly ? null : <span className="truncate">{label}</span>}
                {name === "cards" && count > 0 ? (
                  <span className="shrink-0 rounded-full bg-primary px-1.5 font-medium text-2xs text-primary-foreground leading-4.5 tabular-nums">
                    {count}
                  </span>
                ) : null}
                {name === "chat" && running ? (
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
        ) : null}
      </header>
      {news && !wide ? (
        <p
          role="status"
          className="shrink-0 border-border border-b bg-card px-3 py-1.5 text-center text-muted-foreground text-xs"
        >
          {news}
        </p>
      ) : null}
      {view === "call" ? null : <CallBar />}
      <main className="relative min-h-0 flex-1">
        <Panel view="cards" now={view}>
          {(visible) => <Cards visible={visible} />}
        </Panel>
        <Panel view="chat" now={view}>
          {(visible) => <Chat visible={visible} />}
        </Panel>
        <Panel view="call" now={view}>
          {(visible) => (
            <Suspense
              fallback={<p className="m-auto text-muted-foreground text-sm">Відкриваю дзвінок…</p>}
            >
              <CallView visible={visible} />
            </Suspense>
          )}
        </Panel>
      </main>
      <Toaster />
      <Lightbox />
      <Help />
    </div>
  );
}

/** Also a part of the page that a newer build has replaced: a reload brings the new one. */
export class Guard extends Component<
  { readonly children: ReactNode },
  { readonly broken: boolean }
> {
  override state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  override render() {
    if (!this.state.broken) return this.props.children;
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-3 p-6 text-center text-sm">
        <p>Сторінка зламалась. Те, що ти відповів і написав, збережено.</p>
        <button
          type="button"
          onClick={() => location.reload()}
          className="h-11 cursor-pointer rounded-lg bg-primary px-5 font-medium text-primary-foreground"
        >
          Оновити
        </button>
      </div>
    );
  }
}
