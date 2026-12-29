// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- a plain page, with no Effect runtime
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
} from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "~/components/ui/button";

import type { ChatEntry, ChatPage } from "../shared/protocol.ts";
import { Badge, KIND, WorkRow } from "./cards.tsx";
import { cn } from "./cn.ts";
import { t3ThreadHref } from "./deeplink.ts";
import { chatStore, deskStateStore, loadOlder, olderProblemStore, onlineStore } from "./desk.ts";
import { appendDictatedText, cancelDictation, dictationStore } from "./dictation.ts";
import { canForbidFocus, reachPage, reachStore, setTalking } from "./guard.ts";
import { Markdown } from "./markdown.tsx";
import { CardVoiceBar, DictationBar, MicButton } from "./mic.tsx";
import {
  answerCard,
  attachmentsOf,
  confirmedKeysStore,
  forget,
  hasMissingAttachments,
  leftKeys,
  type Parcel,
  parcelsStore,
  resendMessage,
  sendMessage,
  takeParcelAttachments,
  unshownMessages,
} from "./outbox.ts";
import { PageFrame } from "./page.tsx";
import {
  addPhotosToScope,
  clearScopePhotos,
  isScopePreparingPhotos,
  PhotoPickButton,
  PhotoStrip,
  readScopePhotos,
  removeScopePhotoAt,
  removeScopePhotoById,
  restoreScopePhotos,
  useScopePhotos,
} from "./photos.tsx";
import {
  clearShareFromUrl,
  consumeSharedPayload,
  extractShareToken,
  focusTextareaAtEnd,
  mergeSharedDraft,
} from "./share.ts";
import { createKeptStore, createStore, deskStore, useStore } from "./store.ts";
import { say } from "./toast.tsx";

const clock = new Intl.DateTimeFormat("uk", { hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat("uk", { day: "numeric", month: "long" });
const dayOf = (iso: string) => new Date(iso).toDateString();
function dayName(iso: string) {
  const now = new Date();
  if (dayOf(iso) === now.toDateString()) return "Сьогодні";
  now.setDate(now.getDate() - 1);
  return dayOf(iso) === now.toDateString() ? "Учора" : day.format(new Date(iso));
}

/** Pages that took the caret out of the message field, where the browser cannot forbid that. */
const thievesStore = createStore<readonly string[]>([]);

/** Far pages give their frame back, so a long talk does not fill the phone's memory. */
const NEAR = "1500px 0px";

/** A card inside the talk. One that waits can be answered here; the others are to read. */
function InlinePage(props: {
  readonly page: ChatPage;
  readonly environmentId: string;
  readonly visible: boolean;
}) {
  const { page, visible } = props;
  const state = useStore(deskStateStore);
  const parcels = useStore(parcelsStore);
  const confirmedKeys = useStore(confirmedKeysStore);
  const open = useStore(reachStore) === page.pageId;
  const stopped = useStore(thievesStore).includes(page.pageId);
  const boxRef = useRef<HTMLDivElement>(null);
  const commentRef = useRef<((text: string) => void) | null>(null);
  const pendingCommentsRef = useRef<string[]>([]);
  const [canComment, setCanComment] = useState(false);
  const photoScope = page.cardKey ?? `inline:${page.pageId}`;
  const { photos } = useScopePhotos(photoScope);
  const frameReadyRef = useRef(false);
  const [near, setNear] = useState(false);
  const addFiles = (files: readonly File[]) => {
    void addPhotosToScope(photoScope, files);
  };
  const removePhoto = (index: number) => removeScopePhotoAt(photoScope, index);
  const flushPendingComments = () => {
    if (
      !frameReadyRef.current ||
      reachStore.get() !== page.pageId ||
      pendingCommentsRef.current.length === 0
    )
      return;
    for (const spoken of pendingCommentsRef.current.splice(0)) commentRef.current?.(spoken);
  };
  const handleCanComment = (can: boolean) => {
    frameReadyRef.current = can;
    if (can) setCanComment(true);
    flushPendingComments();
  };
  const [height, setHeight] = useState<number>();
  const [answeredKey, setAnsweredKey] = useState<string | null>(null);
  const effectiveCardKey = page.cardKey ?? answeredKey;
  const card = state?.cards.find((it) => it.key === effectiveCardKey);
  const sent = effectiveCardKey !== null && leftKeys(parcels).has(effectiveCardKey);
  const confirmed = effectiveCardKey !== null && confirmedKeys.includes(effectiveCardKey);
  const sending = sent && !confirmed;
  // The same card is live in the other view: only one of the two may hold his picks.
  const live = near && (visible || card === undefined);
  useEffect(() => {
    if (!live) frameReadyRef.current = false;
  }, [live]);
  useEffect(() => {
    if (open && live) flushPendingComments();
  }, [open, live]);
  useEffect(() => {
    const box = boxRef.current!;
    const watch = new IntersectionObserver(
      (entries) => {
        const isNear = entries.at(-1)!.isIntersecting;
        // He writes in it, however far he scrolls to read.
        if (!isNear && box.contains(document.activeElement)) return;
        if (!isNear && box.clientHeight > 0) setHeight(box.clientHeight);
        setNear(isNear);
      },
      { root: box.closest("[data-chat-scroller]"), rootMargin: NEAR },
    );
    watch.observe(box);
    return () => watch.disconnect();
  }, []);
  return (
    <section className="mt-3 rounded-2xl border border-border bg-background shadow-sm">
      <header className="flex items-center gap-2 border-border border-b px-3.5 py-2 text-xs">
        {card && !sent ? <Badge {...KIND[card.kind]} /> : null}
        {(() => {
          const title = card && !sent ? card.threadTitle : page.title;
          const href = card ? t3ThreadHref(card.environmentId, card.threadId) : null;
          return href ? (
            <a
              href={href}
              target="_top"
              rel="noreferrer"
              title="Відкрити в T3"
              className="min-w-0 flex-1 cursor-pointer truncate text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            >
              {title}
            </a>
          ) : (
            <span className="min-w-0 flex-1 truncate text-muted-foreground">{title}</span>
          );
        })()}
        {confirmed ? (
          <span className="inline-flex shrink-0 items-center gap-1 font-medium text-success-foreground">
            <CheckIcon className="size-3.5" strokeWidth={2.5} /> Надіслано
          </span>
        ) : sending ? (
          <span className="shrink-0 text-muted-foreground">Надсилаю…</span>
        ) : null}
      </header>
      <div
        ref={boxRef}
        className="relative md:p-1"
        style={live ? undefined : { minHeight: height ?? 420 }}
      >
        {stopped ? (
          <p role="alert" className="p-4 text-sm text-warning-foreground">
            Ця сторінка забирала клавіші, поки ти писав. Я її закрив.
          </p>
        ) : live ? (
          <div inert={!open}>
            <PageFrame
              environmentId={card?.environmentId ?? props.environmentId}
              pageId={page.pageId}
              title={page.title}
              front={visible}
              keys
              imageIds={photos.map((photo) => photo.id)}
              onAddImages={card && !sent ? addFiles : undefined}
              onRemoveImage={card && !sent ? removePhoto : undefined}
              onAnswer={
                card && !sent
                  ? (text) => {
                      if (isScopePreparingPhotos(photoScope)) return "Зачекай, фото ще готуються.";
                      const attached = readScopePhotos(photoScope);
                      if (!answerCard(card, text, undefined, attached))
                        return "Відповідь уже пішла.";
                      clearScopePhotos(photoScope);
                      setAnsweredKey(card.key);
                      return undefined;
                    }
                  : undefined
              }
              onCanComment={handleCanComment}
              commentRef={commentRef}
            />
          </div>
        ) : null}
        {live && !stopped && !open ? (
          <div
            data-shield
            className="absolute inset-0 z-1"
            onPointerMove={(event) => {
              if (event.movementX !== 0 || event.movementY !== 0) reachPage(page.pageId, false);
            }}
            onPointerDown={(event) => {
              if (event.pointerType === "mouse") reachPage(page.pageId, true);
            }}
            // A finger that comes down may only want to scroll.
            onClick={({ nativeEvent }) => {
              if ((nativeEvent as PointerEvent).pointerType !== "mouse")
                reachPage(page.pageId, true);
            }}
          />
        ) : null}
      </div>
      {live && !stopped && card && !sent && photos.length > 0 ? (
        <PhotoStrip
          photos={photos}
          numbered
          onRemove={(_id, index) => removePhoto(index)}
          className="border-border/60 border-t px-2.5 pt-2.5 pb-1 md:px-3"
        />
      ) : null}
      {live && !stopped && card && !sent && canComment ? (
        <CardVoiceBar
          owner={`inline:${page.pageId}`}
          active={visible && live && !stopped && !sent}
          leading={
            <PhotoPickButton
              scope={photoScope}
              icon="attach"
              className="size-8 rounded-lg hover:bg-muted pointer-coarse:size-9"
            />
          }
          onBeforeStart={() => {
            if (reachStore.get() !== page.pageId) reachPage(page.pageId, true);
          }}
          onText={(spoken) => {
            pendingCommentsRef.current.push(spoken);
            if (reachStore.get() !== page.pageId) reachPage(page.pageId, true);
            if (frameReadyRef.current) {
              requestAnimationFrame(() => flushPendingComments());
            }
          }}
        />
      ) : null}
    </section>
  );
}

function AgentEntry({ entry }: { readonly entry: ChatEntry }) {
  const [open, setOpen] = useState(false);
  const summary = entry.text.replace(/```\w*\n?|\*\*|`/g, "").trim();
  return (
    <div className="max-w-[92%] rounded-xl border border-border/70 bg-card/50 text-sm md:max-w-[80%]">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full cursor-pointer items-start gap-1.5 rounded-xl px-2.5 py-2 text-left text-xs hover:bg-muted pointer-coarse:min-h-11"
      >
        <ChevronRightIcon
          className={cn("mt-0.5 size-3.5 shrink-0 text-muted-foreground", open && "rotate-90")}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{entry.name ?? "Агент"}</span>
          {open ? null : <span className="line-clamp-2 text-muted-foreground">{summary}</span>}
        </span>
        <time className="shrink-0 text-2xs text-muted-foreground tabular-nums">
          {clock.format(new Date(entry.at))}
        </time>
      </button>
      {open ? <Markdown text={entry.text} className="px-3.5 pb-3 text-sm leading-relaxed" /> : null}
    </div>
  );
}

const Entry = memo(function Entry(props: {
  readonly entry: ChatEntry;
  readonly newDay: boolean;
  readonly environmentId: string;
  readonly visible: boolean;
}) {
  const { entry } = props;
  const time = clock.format(new Date(entry.at));
  return (
    <li data-entry={entry.id} className="flex flex-col">
      {props.newDay ? (
        <p className="pt-2 pb-5 text-center text-muted-foreground text-xs">{dayName(entry.at)}</p>
      ) : null}
      {entry.from === "tao" ? (
        <div className="flex flex-col items-end gap-1">
          <div className="min-w-0 max-w-[86%] rounded-2xl bg-message p-3 text-message-foreground md:max-w-[80%]">
            <Markdown text={entry.text} className="user-message-markdown leading-relaxed" />
          </div>
          <time className="px-1 text-2xs text-muted-foreground tabular-nums">{time}</time>
        </div>
      ) : entry.from === "agent" ? (
        <AgentEntry entry={entry} />
      ) : (
        <div className="min-w-0 px-1">
          {entry.text ? (
            <Markdown
              text={entry.text}
              streaming={entry.streaming}
              className="text-[0.9375rem] leading-relaxed"
            />
          ) : null}
          {entry.streaming ? null : (
            <time className="mt-1 block text-2xs text-muted-foreground tabular-nums">{time}</time>
          )}
        </div>
      )}
      {entry.pages.map((page) => (
        <InlinePage
          key={page.pageId}
          page={page}
          environmentId={props.environmentId}
          visible={props.visible}
        />
      ))}
    </li>
  );
});

function Outgoing({ parcel, online }: { readonly parcel: Parcel; readonly online: boolean }) {
  const failed = parcel.failed !== undefined;
  const photos = attachmentsOf(parcel.requestId);
  const photoCount = parcel.attachmentCount ?? photos.length;
  return (
    <li className="flex flex-col items-end gap-1">
      <div
        className={cn(
          "min-w-0 max-w-[86%] whitespace-pre-wrap rounded-2xl bg-message p-3 text-message-foreground leading-relaxed [overflow-wrap:anywhere] md:max-w-[80%]",
          failed ? "border border-destructive/50" : "opacity-75",
        )}
      >
        {photos.length > 0 ? (
          <div className={cn("flex flex-wrap gap-1.5", parcel.text && "mb-2")}>
            {photos.map((photo, index) => (
              <img
                key={index}
                src={photo.dataUrl}
                alt={photo.name}
                className="size-16 rounded-lg object-cover"
              />
            ))}
          </div>
        ) : photoCount > 0 ? (
          <p className={cn("text-xs opacity-80", parcel.text && "mb-1")}>Фото: {photoCount}</p>
        ) : null}
        {parcel.text}
      </div>
      {failed ? (
        <div role="alert" className="flex max-w-[86%] flex-wrap items-center justify-end gap-2">
          <p className="text-destructive-foreground text-xs">Не дійшло. {parcel.failed}</p>
          {hasMissingAttachments(parcel) ? null : (
            <Button
              variant="outline"
              size="xs"
              className="pointer-coarse:h-11"
              onClick={() => resendMessage(parcel)}
            >
              Ще раз
            </Button>
          )}
          <Button
            variant="ghost"
            size="xs"
            className="pointer-coarse:h-11"
            onClick={() => {
              const kept = attachmentsOf(parcel.requestId);
              if (kept.length > 0 && !restoreScopePhotos(CHAT_MIC_OWNER, kept)) return;
              takeParcelAttachments(parcel.requestId);
              if (parcel.text)
                textStore.set((text) => (text ? `${parcel.text}\n${text}` : parcel.text));
              forget(parcel.requestId);
            }}
          >
            Виправити
          </Button>
        </div>
      ) : parcel.arrivedAt !== undefined ? (
        <p className="inline-flex items-center gap-1 px-1 text-2xs text-success-foreground">
          <CheckIcon className="size-3" strokeWidth={2.5} /> Надіслано
        </p>
      ) : (
        <p className="px-1 text-2xs text-muted-foreground">
          {online ? "Надсилаю…" : "Чекає на зв'язок, дійде саме"}
        </p>
      )}
    </li>
  );
}

const textStore = createKeptStore("desk:message", "");
const shareFocusPendingStore = createStore(false);

const CHAT_MIC_OWNER = "chat:composer";

function Composer({ visible, onSend }: { readonly visible: boolean; readonly onSend: () => void }) {
  const text = useStore(textStore);
  const onDesk = useStore(deskStore);
  const dictation = useStore(dictationStore);
  const pendingShareFocus = useStore(shareFocusPendingStore);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const { photos, preparing } = useScopePhotos(CHAT_MIC_OWNER);
  const canSend = !preparing && (text.trim() !== "" || photos.length > 0);
  const dictating = dictation.owner === CHAT_MIC_OWNER && dictation.phase !== "idle";
  useEffect(() => {
    if (!visible) cancelDictation(CHAT_MIC_OWNER);
  }, [visible]);
  useEffect(() => () => cancelDictation(CHAT_MIC_OWNER), []);
  // On a phone focus would raise the keyboard over the talk he came to read.
  useEffect(() => {
    if (visible && onDesk) fieldRef.current?.focus({ preventScroll: true });
  }, [visible, onDesk]);
  // After receiving a Web Share Target payload, focus the composer at the end so Tao can add a comment right away.
  useEffect(() => {
    if (!visible || !pendingShareFocus || dictating) return;
    let cancelled = false;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      if (cancelled) return;
      const field = fieldRef.current;
      if (!field) return;
      focusTextareaAtEnd(field);
      shareFocusPendingStore.set(false);
      raf2 = requestAnimationFrame(() => {
        if (cancelled || document.activeElement !== field) return;
        const end = field.value.length;
        field.setSelectionRange(end, end);
        field.scrollTop = field.scrollHeight;
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, [visible, pendingShareFocus, dictating]);
  // `inert` does not stop a page that he touched seconds ago. No honest page takes the caret, so
  // the first that does is closed.
  const leaveField = () =>
    setTimeout(() => {
      const taker = document.activeElement;
      const id = taker instanceof HTMLIFrameElement ? taker.dataset.pageId! : null;
      if (!canForbidFocus && id !== null && reachStore.get() !== id) {
        thievesStore.set((ids) => [...ids, id]);
        fieldRef.current?.focus({ preventScroll: true });
      }
    });
  const submit = () => {
    if (!canSend || isScopePreparingPhotos(CHAT_MIC_OWNER)) return;
    const attached = readScopePhotos(CHAT_MIC_OWNER);
    sendMessage(text.trim(), attached);
    textStore.set("");
    clearScopePhotos(CHAT_MIC_OWNER);
    onSend();
    if (onDesk) fieldRef.current?.focus({ preventScroll: true });
  };
  return (
    <div className="flex flex-col rounded-3xl border border-foreground/8 bg-card shadow-composer transition-[border-color] focus-within:border-foreground/16">
      <PhotoStrip
        photos={photos}
        onRemove={(id) => removeScopePhotoById(CHAT_MIC_OWNER, id)}
        className="px-3 pt-2.5 pb-1"
      />
      <div className="flex items-end gap-1 py-1 pr-1.5 pl-1.5">
        {dictating ? (
          <DictationBar
            owner={CHAT_MIC_OWNER}
            className="min-h-10 py-0.5 pl-1.5 pointer-coarse:min-h-11"
          />
        ) : (
          <>
            <PhotoPickButton scope={CHAT_MIC_OWNER} className="mb-0.5" />
            <textarea
              ref={fieldRef}
              aria-label="Повідомлення для Optimus"
              placeholder="Напиши Optimus"
              rows={1}
              enterKeyHint={onDesk ? "send" : "enter"}
              value={text}
              onBlur={leaveField}
              onPaste={(event) => {
                const files = Array.from(event.clipboardData.files).filter((file) =>
                  file.type.startsWith("image/"),
                );
                if (files.length === 0) return;
                event.preventDefault();
                void addPhotosToScope(CHAT_MIC_OWNER, files);
              }}
              onChange={(event) => {
                textStore.set(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || !onDesk) return;
                if (event.key !== "Enter" || event.shiftKey || event.altKey) return;
                event.preventDefault();
                submit();
              }}
              className="field-sizing-content block max-h-[min(15rem,40dvh)] min-w-0 flex-1 resize-none self-center bg-transparent px-1 py-2.5 text-base leading-6 placeholder:text-muted-foreground focus:outline-none"
            />
            <MicButton
              owner={CHAT_MIC_OWNER}
              label="Голосове повідомлення"
              className="mb-0.5"
              onText={(spoken) => {
                textStore.set((prev) => appendDictatedText(prev, spoken));
                if (deskStore.get()) fieldRef.current?.focus({ preventScroll: true });
              }}
            />
            <button
              type="button"
              aria-label="Надіслати"
              disabled={!canSend}
              // The keyboard stays up.
              onPointerDown={(event) => event.preventDefault()}
              onClick={submit}
              className={cn(
                "mb-0.5 flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors duration-200 disabled:cursor-default pointer-coarse:size-11",
                canSend ? "bg-foreground text-background" : "bg-foreground/8 text-muted-foreground",
              )}
            >
              <ArrowUpIcon className="size-4.5" strokeWidth={2.25} />
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function WorkTray() {
  const state = useStore(deskStateStore);
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(tick);
  }, [open]);
  const work = state?.work ?? [];
  if (work.length === 0) return null;
  const working = work.filter((item) => item.state !== "later");
  const later = work.filter((item) => item.state === "later");
  const hasRunning = working.some((item) => item.state === "running");
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <div className="shrink-0 border-border border-b bg-card/40">
      <div className="mx-auto w-full max-w-(--chat-content-max-width)">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((was) => !was)}
          className="flex h-10 w-full cursor-pointer items-center gap-3 px-3 text-left text-muted-foreground text-xs transition-colors hover:text-foreground md:px-6"
        >
          {working.length > 0 ? (
            <span className="inline-flex items-center gap-1.5">
              <span
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  hasRunning ? "bg-info" : "border border-muted-foreground",
                )}
              />
              <span className={cn(hasRunning && "font-medium text-foreground")}>
                У роботі {working.length}
              </span>
            </span>
          ) : null}
          {later.length > 0 ? (
            <span className="inline-flex items-center gap-1.5">
              <span className="size-1.5 shrink-0 rounded-full border border-muted-foreground" />
              <span>Повернуться пізніше {later.length}</span>
            </span>
          ) : null}
          <span className="flex-1" />
          <Chevron className="size-3.5 shrink-0" />
        </button>
        {open ? (
          <div className="max-h-[40dvh] overflow-y-auto border-border/60 border-t px-2 pt-1.5 pb-2.5 md:px-4">
            {working.length > 0 ? (
              <div className="flex flex-col gap-0.5">
                {later.length > 0 ? (
                  <p className="px-2.5 pt-0.5 pb-0.5 font-medium text-2xs text-muted-foreground/80">
                    У роботі
                  </p>
                ) : null}
                {working.map((item) => (
                  <WorkRow key={item.key} work={item} now={now} />
                ))}
              </div>
            ) : null}
            {later.length > 0 ? (
              <div className={cn("flex flex-col gap-0.5", working.length > 0 && "mt-2")}>
                <p className="px-2.5 pt-0.5 pb-0.5 font-medium text-2xs text-muted-foreground/80">
                  Повернуться пізніше
                </p>
                {later.map((item) => (
                  <WorkRow key={item.key} work={item} now={now} />
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

const END_PX = 48;
const LOAD_PX = 900;

export function Chat({ visible }: { readonly visible: boolean }) {
  useLayoutEffect(() => setTalking(visible), [visible]);
  useEffect(() => {
    const consume = async () => {
      const token = extractShareToken(window.location);
      if (!token) return;
      clearShareFromUrl();
      const payload = await consumeSharedPayload(token);
      if (!payload) return;
      if (payload.draftText) {
        textStore.set((prev) => mergeSharedDraft(prev, payload.draftText));
      }
      if (payload.files.length > 0) {
        void addPhotosToScope(CHAT_MIC_OWNER, payload.files);
      }
      if (payload.draftText || payload.files.length > 0) {
        cancelDictation(CHAT_MIC_OWNER);
        shareFocusPendingStore.set(true);
      }
      if (payload.droppedCount > 0) {
        say(`Додано лише до 6 зображень (пропущено: ${payload.droppedCount}).`);
      }
    };
    void consume();
    const onCheck = () => void consume();
    window.addEventListener("hashchange", onCheck);
    document.addEventListener("visibilitychange", onCheck);
    return () => {
      window.removeEventListener("hashchange", onCheck);
      document.removeEventListener("visibilitychange", onCheck);
    };
  }, []);
  const chat = useStore(chatStore);
  const parcels = useStore(parcelsStore);
  const online = useStore(onlineStore);
  const olderProblem = useStore(olderProblemStore);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  /** He reads the end, so new words keep it in sight. */
  const atEnd = useRef(true);
  /** The heights at the last scroll: a talk that grew has not been scrolled by him. */
  const size = useRef("");
  const [away, setAway] = useState(false);
  const anchor = useRef<{ id: string; top: number } | null>(null);

  const entries = chat?.entries ?? [];
  const outgoing = unshownMessages(parcels, entries);
  const firstId = entries[0]?.id;

  const toEnd = () => {
    atEnd.current = true;
    setAway(false);
    scrollerRef.current?.scrollTo({ top: scrollerRef.current.scrollHeight });
  };
  const ask = () => {
    const scroller = scrollerRef.current;
    if (!visible || scroller === null || !chat?.earlier || scroller.scrollTop > LOAD_PX) return;
    void loadOlder();
  };
  const onScroll = () => {
    const scroller = scrollerRef.current!;
    const now = `${scroller.scrollHeight}:${scroller.clientHeight}`;
    const grown = now !== size.current;
    size.current = now;
    if (grown && atEnd.current) scroller.scrollTop = scroller.scrollHeight;
    const rest = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    atEnd.current = rest <= END_PX;
    setAway(rest > scroller.clientHeight);
    const top = scroller.getBoundingClientRect().top;
    const row = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-entry]") ?? [])].find(
      (it) => it.getBoundingClientRect().bottom > top,
    );
    anchor.current = row
      ? { id: row.dataset.entry!, top: row.getBoundingClientRect().top - top }
      : null;
    ask();
  };

  // Older messages came in above: what he reads stays where it was.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const kept = anchor.current;
    if (!firstId || scroller === null || kept === null || atEnd.current) return;
    const row = listRef.current?.querySelector(`[data-entry="${CSS.escape(kept.id)}"]`);
    if (!row) return;
    const top = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    if (Math.abs(top - kept.top) > 1) scroller.scrollTop += top - kept.top;
  }, [firstId]);
  useEffect(ask, [firstId, visible]);

  // The page of a card grows after its message, and a keyboard takes height: the end stays in sight.
  useEffect(() => {
    const scroller = scrollerRef.current;
    const list = listRef.current;
    if (scroller === null || list === null) return;
    const watch = new ResizeObserver(() => {
      if (!atEnd.current) return;
      scroller.scrollTop = scroller.scrollHeight;
      size.current = `${scroller.scrollHeight}:${scroller.clientHeight}`;
    });
    watch.observe(scroller);
    watch.observe(list);
    return () => watch.disconnect();
  }, [chat === null]);

  if (chat === null)
    return (
      <p role="status" className="m-auto p-6 text-muted-foreground text-sm">
        {online ? "Завантажую розмову…" : "З'єднуюся…"}
      </p>
    );
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <WorkTray />
      <div
        ref={scrollerRef}
        data-chat-scroller
        onScroll={onScroll}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pt-4 pb-3 scrollbar-gutter-both md:px-6"
      >
        <ol
          ref={listRef}
          aria-label="Розмова з Optimus"
          className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-5"
        >
          <li className="min-h-6 text-center text-muted-foreground text-xs">
            {chat.earlier === null ? (
              "Початок розмови"
            ) : olderProblem ? (
              <button
                type="button"
                className="min-h-11 cursor-pointer px-3 underline underline-offset-2"
                onClick={() => void loadOlder()}
              >
                Старіші повідомлення не завантажились. Ще раз
              </button>
            ) : (
              "Завантажую старіші…"
            )}
          </li>
          {entries.map((entry, index) => (
            <Entry
              key={entry.id}
              entry={entry}
              newDay={index === 0 || dayOf(entries[index - 1]!.at) !== dayOf(entry.at)}
              environmentId={chat.environmentId}
              visible={visible}
            />
          ))}
          {outgoing.map((parcel) => (
            <Outgoing key={parcel.requestId} parcel={parcel} online={online} />
          ))}
          {chat.running ? (
            <li
              role="status"
              className="flex items-center gap-2 px-1 text-muted-foreground text-sm"
            >
              <span className="size-2 shrink-0 rounded-full bg-info" />
              <span className="min-w-0 truncate">{chat.activity ?? "Працює"}</span>
            </li>
          ) : null}
        </ol>
      </div>
      <div className="relative shrink-0 px-2 pt-1 pb-[calc(env(safe-area-inset-bottom)+0.5rem)] md:px-6 md:pb-4">
        {away ? (
          <button
            type="button"
            aria-label="До останнього повідомлення"
            onClick={toEnd}
            className="-top-14 absolute right-4 flex size-11 cursor-pointer items-center justify-center rounded-full border border-border bg-popover shadow-lg hover:bg-accent md:right-8"
          >
            <ArrowDownIcon className="size-4.5" />
          </button>
        ) : null}
        <div className="mx-auto w-full max-w-(--chat-content-max-width)">
          <Composer visible={visible} onSend={() => requestAnimationFrame(toEnd)} />
        </div>
      </div>
    </div>
  );
}
