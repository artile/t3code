import { OptimusDeskShell } from "@t3tools/optimus-desk-ui/DeskShell";
import { BellIcon, BellOffIcon, BellRingIcon } from "@t3tools/optimus-desk-ui/hugeicons";
import { DeskButton } from "@t3tools/optimus-desk-ui/primitives";
import { useLate, useStore } from "@t3tools/optimus-desk-ui/store";
import { say } from "@t3tools/optimus-desk-ui/toast";
import {
  Component,
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { isCardAside } from "../../../../packages/client-runtime/src/cardEdits.ts";
import { Cards } from "./cards.tsx";
import { cn } from "./cn.ts";
import { asideStore, chatStore, deskStateStore, goTo, onlineStore, viewStore } from "./desk.ts";
import { syncFavicon } from "./favicon.ts";
import { helpStore } from "./helpStore.ts";
import { retryChunk } from "./lazyRetry.ts";
import { authDeniedStore, toLogin } from "./net.ts";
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
import { extractShareToken, hasShareError } from "./share.ts";
import { dismissSplashNow, isSplashDone, signalSplashReady, subscribeSplash } from "./splash.ts";

const Chat = lazy(retryChunk(() => import("./chat.tsx").then((m) => ({ default: m.Chat }))));
const CallView = lazy(retryChunk(() => import("./call/view.tsx")));
const CallBar = lazy(
  retryChunk(() => import("./call/bar.tsx").then((m) => ({ default: m.CallBar }))),
);
const Help = lazy(retryChunk(() => import("./help.tsx").then((m) => ({ default: m.Help }))));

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
    <div ref={wrapRef} className="relative flex flex-1 md:flex-none md:shrink-0">
      <button
        type="button"
        aria-label={label}
        aria-haspopup={pushState === "on" ? "menu" : undefined}
        aria-expanded={pushState === "on" ? menuOpen : undefined}
        disabled={pushState === "busy"}
        onClick={() => void onClick()}
        className={cn(
          "desk-pressable relative flex h-11 w-full cursor-pointer items-center justify-center rounded-[12px] transition-colors hover:text-(--desk-ink) disabled:opacity-40 pointer-fine:h-8 md:size-8 md:rounded-[11px] md:hover:bg-(--desk-fill-hover)",
          pushState === "on" ? "text-(--desk-ink)" : "text-(--desk-ink-2)",
        )}
      >
        <span className="relative inline-flex items-center justify-center">
          <Icon className="size-5 md:size-4" />
          {pushState === "on" ? (
            <span className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-(--desk-ok)" />
          ) : null}
        </span>
      </button>
      {menuOpen && pushState === "on" ? (
        <div
          role="menu"
          className="desk-pop absolute top-full right-0 z-50 mt-1.5 flex w-54 flex-col rounded-(--desk-r-panel) border border-(--desk-line) bg-(--desk-raised) p-1 text-(length:--desk-text-ui) shadow-(--desk-shadow-raised)"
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
            className="flex min-h-11 w-full cursor-pointer items-center rounded-[16px] px-3 text-left text-(--desk-ink) transition-colors hover:bg-(--desk-subtle) md:min-h-8.5"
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
            className="flex min-h-11 w-full cursor-pointer items-center rounded-[16px] px-3 text-left text-(--desk-ink-2) transition-colors hover:bg-(--desk-subtle) hover:text-(--desk-ink) md:min-h-8.5"
          >
            Вимкнути сповіщення
          </button>
        </div>
      ) : null}
    </div>
  );
}

function LazyHelp() {
  const open = useStore(helpStore);
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  if (!mounted) return null;
  return (
    <Suspense fallback={null}>
      <Help />
    </Suspense>
  );
}

export function App() {
  const view = useStore(viewStore);
  const authDenied = useStore(authDeniedStore);
  const count = useCount();
  const deskReady = useStore(deskStateStore) !== null;
  const chatReady = useStore(chatStore) !== null;
  const running = useStore(chatStore)?.running === true;
  const news = useNews();
  const splashDone = useSyncExternalStore(subscribeSplash, isSplashDone, () => true);
  const [callVisited, setCallVisited] = useState(view === "call");
  if (view === "call" && !callVisited) setCallVisited(true);
  const initialReady = authDenied || view === "call" || (view === "chat" ? chatReady : deskReady);
  useEffect(() => {
    if (authDenied) dismissSplashNow();
    else if (initialReady) signalSplashReady();
  }, [authDenied, initialReady]);
  useEffect(() => {
    if (!extractShareToken(window.location) && !hasShareError(window.location)) return;
    const hashQueryIndex = window.location.hash.indexOf("?");
    if (hashQueryIndex >= 0) {
      const suffix = window.location.hash.slice(hashQueryIndex);
      if (window.location.hash !== `#chat${suffix}`) {
        window.location.hash = `chat${suffix}`;
      }
      return;
    }
    goTo("chat");
  }, []);
  useEffect(() => {
    if (!splashDone) return;
    let canceled = false;
    const run = () => {
      if (canceled) return;
      void ensureServiceWorker();
      void refreshPushState();
      // Gently warm the Chat chunk after splash so tapping the Optimus tab feels instant.
      void import("./chat.tsx").catch(() => {});
    };
    const ric = window.requestIdleCallback;
    if (typeof ric === "function") {
      const handle = ric(run, { timeout: 250 });
      return () => {
        canceled = true;
        window.cancelIdleCallback?.(handle);
      };
    }
    const timer = window.setTimeout(run, 120);
    return () => {
      canceled = true;
      window.clearTimeout(timer);
    };
  }, [splashDone]);
  useEffect(() => {
    document.title = count > 0 ? `(${count}) Optimus` : "Optimus";
    if (!splashDone) return;
    const timer = window.setTimeout(() => {
      syncAppBadge(count);
      syncFavicon(count);
    }, 80);
    return () => window.clearTimeout(timer);
  }, [count, splashDone]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.metaKey || event.shiftKey || event.altKey || event.code !== "KeyG") return;
      event.preventDefault();
      if (!event.repeat) goTo(viewStore.get() === "cards" ? "chat" : "cards");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (authDenied) {
    return (
      <div
        data-desk-surface=""
        className="flex h-dvh flex-col items-center justify-center gap-4 bg-(--desk-canvas) p-6 text-center text-(--desk-ink) text-sm"
      >
        <p className="font-medium">Доступ заборонено або сесія завершилась.</p>
        <p className="max-w-xs text-(--desk-ink-2) text-xs">
          Кешовані дані очищено. Увійди знову, щоб продовжити роботу з Optimus.
        </p>
        <DeskButton className="h-11 px-5" onClick={toLogin}>
          Увійти знову
        </DeskButton>
      </div>
    );
  }

  return (
    <OptimusDeskShell
      view={view}
      onViewChange={goTo}
      cardCount={count}
      optimusRunning={running}
      showCallTab
      headerTrailing={<PushButton />}
      news={news || undefined}
      callBar={
        callVisited ? (
          <Suspense fallback={null}>
            <CallBar />
          </Suspense>
        ) : null
      }
      help={<LazyHelp />}
      panels={{
        cards: <Cards visible={view === "cards"} />,
        chat: (
          <Suspense
            fallback={
              <p className="m-auto text-(--desk-ink-2) text-(length:--desk-text-ui)">
                Відкриваю розмову…
              </p>
            }
          >
            <Chat visible={view === "chat"} />
          </Suspense>
        ),
        call: (
          <Suspense
            fallback={
              <p className="m-auto text-(--desk-ink-2) text-(length:--desk-text-ui)">
                Відкриваю дзвінок…
              </p>
            }
          >
            <CallView visible={view === "call"} />
          </Suspense>
        ),
      }}
    />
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
  override componentDidCatch() {
    dismissSplashNow();
  }
  override render() {
    if (!this.state.broken) return this.props.children;
    return (
      <div
        data-desk-surface=""
        className="flex h-dvh flex-col items-center justify-center gap-4 bg-(--desk-canvas) p-6 text-center text-(--desk-ink) text-sm"
      >
        <p>Сторінка зламалась. Те, що ти відповів і написав, збережено.</p>
        <DeskButton className="h-11 px-5" onClick={() => location.reload()}>
          Оновити
        </DeskButton>
      </div>
    );
  }
}
