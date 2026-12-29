import { BellIcon, BellOffIcon, BellRingIcon, LayersIcon, PhoneIcon } from "lucide-react";
import { Component, lazy, type ReactNode, Suspense, useEffect, useRef, useState } from "react";

import { isCardAside } from "../../../../packages/client-runtime/src/cardEdits.ts";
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
import { syncFavicon } from "./favicon.ts";
import { Help } from "./help.tsx";
import { Lightbox } from "./lightbox.tsx";
import { leftKeys, parcelsStore, slowStore } from "./outbox.ts";
import {
  disablePush,
  enablePush,
  ensureServiceWorker,
  pushStateStore,
  refreshPushState,
  sendTestPush,
  syncAppBadge,
} from "./push.ts";
import { extractShareToken } from "./share.ts";
import { useLate, useStore, wideStore } from "./store.ts";
import { say, Toaster } from "./toast.tsx";

const CallView = lazy(() => import("./call/view.tsx"));

/** Monochrome Autobot emblem (matching optimus/assets/icon.png) in currentColor. */
function OptimusHeadIcon({ className }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 100 100" fill="currentColor" aria-hidden="true" className={className}>
      {/* Top crown with central cutout */}
      <path
        fillRule="evenodd"
        d="M20 10.5Q50 0.5 80 10.5L76.5 19.5L50 30.5L23.5 19.5ZM39 14.5Q50 11 61 14.5L50 21.5Z"
      />
      {/* Left brow/ear wing with two angled slits */}
      <path
        fillRule="evenodd"
        d="M6 8L17 8L20.5 21.5L38.5 29L41.5 46.5L22.5 46.5L11.5 37ZM14.5 22L33.5 30L34.3 33.5L15.3 25.5ZM16.3 29.5L35.2 37.5L35.8 41L17.2 33Z"
      />
      {/* Right brow/ear wing (mirror) */}
      <path
        fillRule="evenodd"
        d="M94 8L83 8L79.5 21.5L61.5 29L58.5 46.5L77.5 46.5L88.5 37ZM85.5 22L66.5 30L65.7 33.5L84.7 25.5ZM83.7 29.5L64.8 37.5L64.2 41L82.8 33Z"
      />
      {/* Center nose bridge */}
      <path d="M42 30.5L50 34.5L58 30.5L55.2 46.5L54.6 73L45.4 73L44.8 46.5Z" />
      {/* Left lower cheek */}
      <path d="M12 41.5L19 47L20.5 54.5L31 61L31 89.5L14.5 82.5Z" />
      {/* Right lower cheek (mirror) */}
      <path d="M88 41.5L81 47L79.5 54.5L69 61L69 89.5L85.5 82.5Z" />
      {/* Jaw / mouthpiece */}
      <path d="M33.5 60.5L42.5 54L42.5 75.5L57.5 75.5L57.5 54L66.5 60.5L66.5 90.5L60.5 93.2L58 80L42 80L39.5 93.2L33.5 90.5Z" />
      {/* Chin */}
      <path d="M43.8 83L56.2 83L58.2 95L41.8 95Z" />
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
  const aside = new Set(useStore(asideStore));
  const left = leftKeys(parcels);
  return (state?.cards ?? []).filter((card) => !left.has(card.key) && !isCardAside(card, aside))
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

function PushButton() {
  const pushState = useStore(pushStateStore);
  const [menuOpen, setMenuOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  if (pushState === "unsupported" || pushState === "loading") return null;

  const onClick = async () => {
    if (pushState === "busy") return;
    if (pushState === "on") {
      setMenuOpen((was) => !was);
      return;
    }
    if (pushState === "denied") {
      say("Сповіщення заблоковано в браузері.", {
        detail: "Дозволь сповіщення для optimus.warmdevs.com у налаштуваннях сайту.",
        tone: "error",
      });
      return;
    }
    const result = await enablePush();
    if (result.ok) {
      say("Сповіщення увімкнено", {
        action: {
          label: "Надіслати тест",
          run: () => {
            void sendTestPush().then((res) => {
              if (!res.ok) say(res.message, { tone: "error" });
            });
          },
        },
      });
    } else {
      say(result.message, { tone: "error" });
    }
  };

  const Icon = pushState === "on" ? BellRingIcon : pushState === "denied" ? BellOffIcon : BellIcon;
  const label =
    pushState === "on"
      ? "Сповіщення увімкнено"
      : pushState === "denied"
        ? "Сповіщення заблоковано"
        : "Увімкнути сповіщення";

  return (
    <div ref={wrapRef} className="relative shrink-0">
      <button
        type="button"
        aria-label={label}
        aria-expanded={pushState === "on" ? menuOpen : undefined}
        disabled={pushState === "busy"}
        onClick={() => void onClick()}
        className={cn(
          "relative flex size-10 cursor-pointer items-center justify-center rounded-lg transition-colors disabled:opacity-40 md:size-8",
          pushState === "on"
            ? "text-foreground hover:bg-foreground/10"
            : "text-muted-foreground hover:bg-foreground/8 hover:text-foreground",
        )}
      >
        <Icon className="size-4.5 md:size-4" />
        {pushState === "on" ? (
          <span className="absolute top-2 right-2 size-1.5 rounded-full bg-success md:top-1.5 md:right-1.5" />
        ) : null}
      </button>
      {menuOpen && pushState === "on" ? (
        <div
          role="menu"
          className="absolute top-full right-0 z-50 mt-1.5 flex w-48 flex-col gap-0.5 rounded-xl border border-border bg-popover p-1 text-sm shadow-lg"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              void sendTestPush().then((res) => {
                if (res.ok) say("Тестове сповіщення надіслано");
                else say(res.message, { tone: "error" });
              });
            }}
            className="flex h-10 w-full cursor-pointer items-center rounded-lg px-3 text-left hover:bg-accent"
          >
            Тестове сповіщення
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              void disablePush().then((res) => {
                if (res.ok) say("Сповіщення вимкнено");
                else say(res.message, { tone: "error" });
              });
            }}
            className="flex h-10 w-full cursor-pointer items-center rounded-lg px-3 text-left text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            Вимкнути сповіщення
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function App() {
  const view = useStore(viewStore);
  const count = useCount();
  const running = useStore(chatStore)?.running === true;
  const news = useNews();
  const wide = useStore(wideStore);
  useEffect(() => {
    void ensureServiceWorker();
    void refreshPushState();
    if (extractShareToken(window.location)) goTo("chat");
  }, []);
  useEffect(() => {
    document.title = count > 0 ? `(${count}) Optimus` : "Optimus";
    syncAppBadge(count);
    syncFavicon(count);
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
            const isOptimus = name === "chat";
            return (
              <button
                key={name}
                type="button"
                role="tab"
                aria-selected={view === name}
                aria-label={label}
                onClick={() => goTo(name)}
                className={cn(
                  "flex h-11 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 transition-colors md:h-8 md:w-14 md:flex-none md:px-2.5",
                  view === name
                    ? "bg-foreground/10 text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className={cn("shrink-0", isOptimus ? "size-5.5" : "size-5")} />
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
        ) : wide ? (
          <span className="flex-1" />
        ) : null}
        <PushButton />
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
