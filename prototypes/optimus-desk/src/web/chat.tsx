// oxlint-disable effecttsgo/global-timers -- a plain page, with no Effect runtime
import { t3ThreadHref } from "@t3tools/optimus-desk-ui/deeplink";
import { DeskChatView, deskChatTextStore } from "@t3tools/optimus-desk-ui/DeskChatView";
import { cancelDictation } from "@t3tools/optimus-desk-ui/dictation";
import { CheckIcon } from "@t3tools/optimus-desk-ui/hugeicons";
import {
  DESK_KIND,
  DeskBadge,
  DeskEnvIcon,
  DeskModelIcon,
  DeskProjectIcon,
} from "@t3tools/optimus-desk-ui/icons";
import { CardVoiceBar } from "@t3tools/optimus-desk-ui/mic";
import {
  addPhotosToScope,
  clearScopePhotos,
  hasFailedScopePhotos,
  isScopePreparingPhotos,
  PhotoPickButton,
  PhotoStrip,
  readScopePhotos,
  removeScopePhotoAt,
  restoreScopePhotos,
  useScopePhotos,
} from "@t3tools/optimus-desk-ui/photos";
import { createStore, useStore } from "@t3tools/optimus-desk-ui/store";
import { say } from "@t3tools/optimus-desk-ui/toast";
import type { DeskChatPage, DeskOutgoingMessage } from "@t3tools/optimus-desk-ui/types";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { cn } from "./cn.ts";
import { DECISION_HINT, DecisionButtons } from "./decisionButtons.tsx";
import {
  chatStore,
  deskStateStore,
  loadOlder,
  olderProblemStore,
  onlineStore,
  skillsStore,
} from "./desk.ts";
import { canForbidFocus, reachPage, reachStore, setTalking } from "./guard.ts";
import { isOutboundDecisionCard } from "./outboundDecision.ts";
import {
  answerCard,
  attachmentsOf,
  confirmedKeysStore,
  forget,
  hasMissingAttachments,
  leftKeys,
  outboundDecisionsStore,
  parcelsStore,
  resendMessage,
  sendMessage,
  takeParcelAttachments,
  unshownMessages,
} from "./outbox.ts";
import { PageFrame, knownPageHeight } from "./page.tsx";
import { pageScope } from "./drafts.ts";
import {
  clearShareFromUrl,
  consumeSharedPayload,
  extractShareToken,
  hasShareError,
  mergeSharedDraft,
} from "./share.ts";
import { isSplashDone, subscribeSplash } from "./splash.ts";

/** Pages that took the caret out of the message field, where the browser cannot forbid that. */
const thievesStore = createStore<readonly string[]>([]);
const shareFocusPendingStore = createStore(false);
const CHAT_MIC_OWNER = "chat:composer";

/** Far pages give their frame back, so a long talk does not fill the phone's memory. */
const NEAR = "1500px 0px";

/** A card inside the talk. One that waits can be answered here; the others are to read. */
function InlinePage(props: {
  readonly page: DeskChatPage;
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
  const [pageReady, setPageReady] = useState(false);
  const [showPending, setShowPending] = useState(false);
  const photoScope = page.cardKey ?? `inline:${page.pageId}`;
  const { photos } = useScopePhotos(photoScope);
  const frameReadyRef = useRef(false);
  const [near, setNear] = useState(false);
  const addFiles = (files: readonly File[]) => {
    void addPhotosToScope(photoScope, files, {
      environmentId: card?.environmentId ?? props.environmentId,
    });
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
  const envForPage =
    state?.cards.find((it) => it.key === page.cardKey)?.environmentId ?? props.environmentId;
  const [height, setHeight] = useState<number | undefined>(
    () => knownPageHeight(pageScope(envForPage, page.pageId)) ?? undefined,
  );
  const [answeredKey, setAnsweredKey] = useState<string | null>(null);
  const effectiveCardKey = page.cardKey ?? answeredKey;
  const card = state?.cards.find((it) => it.key === effectiveCardKey);
  const outbound = useStore(outboundDecisionsStore) && card && isOutboundDecisionCard(card);
  const sent = effectiveCardKey !== null && leftKeys(parcels).has(effectiveCardKey);
  const confirmed = effectiveCardKey !== null && confirmedKeys.includes(effectiveCardKey);
  const sending = sent && !confirmed;
  // The same card is live in the other view: only one of the two may hold his picks.
  const live = near && (visible || card === undefined);
  useEffect(() => {
    if (!live) {
      frameReadyRef.current = false;
    }
  }, [live]);
  useEffect(() => {
    if (!live || pageReady) return;
    const timer = window.setTimeout(() => setShowPending(true), 2_000);
    return () => {
      window.clearTimeout(timer);
      setShowPending(false);
    };
  }, [live, pageReady]);
  useEffect(() => {
    if (pageReady && boxRef.current && boxRef.current.clientHeight > 0) {
      setHeight(boxRef.current.clientHeight);
    }
  }, [pageReady]);
  useEffect(() => {
    if (!open || !live || !frameReadyRef.current || pendingCommentsRef.current.length === 0) return;
    if (reachStore.get() !== page.pageId) return;
    for (const spoken of pendingCommentsRef.current.splice(0)) commentRef.current?.(spoken);
  }, [open, live, page.pageId]);
  useEffect(() => {
    const box = boxRef.current!;
    const watch = new IntersectionObserver(
      (entries) => {
        const isNear = entries.at(-1)!.isIntersecting;
        // He writes in it, however far he scrolls to read.
        if (!isNear && box.contains(document.activeElement)) return;
        if (!isNear && box.clientHeight > 0) setHeight(box.clientHeight);
        if (!isNear) setPageReady(false);
        setNear(isNear);
      },
      { root: box.closest("[data-chat-scroller]"), rootMargin: NEAR },
    );
    watch.observe(box);
    return () => watch.disconnect();
  }, []);
  const effectivePageReady = live && pageReady;
  const effectiveShowPending = showPending && live && !pageReady;
  const readyToShow = stopped || effectivePageReady || effectiveShowPending;
  return (
    <section
      className={cn(
        "mt-3 overflow-hidden rounded-(--desk-r-surface) border border-(--desk-line) bg-(--desk-surface) transition-opacity duration-150",
        readyToShow ? "opacity-100" : "opacity-0",
      )}
    >
      <header className="flex min-h-12 items-center gap-2 border-(--desk-line-subtle) border-b px-4 py-1 text-sm">
        {card && !sent ? (
          <>
            <DeskProjectIcon
              label={card.label}
              icon={card.projectIcon}
              className="size-5 shrink-0"
            />
            <DeskModelIcon model={card.model} className="size-4 shrink-0" />
            <DeskEnvIcon
              label={card.environmentLabel}
              className="size-3.5 shrink-0 text-(--desk-ink-3)"
            />
          </>
        ) : null}
        {(() => {
          const title = card && !sent ? card.threadTitle : page.title;
          const href = card ? t3ThreadHref(card.environmentId, card.threadId) : null;
          return href ? (
            <a
              href={href}
              target="_top"
              rel="noreferrer"
              aria-label={`Відкрити в T3: ${title}`}
              className="min-w-0 flex-1 cursor-pointer truncate font-medium text-(--desk-ink) underline-offset-2 hover:underline"
            >
              {title}
            </a>
          ) : (
            <span className="min-w-0 flex-1 truncate font-medium text-(--desk-ink-2)">{title}</span>
          );
        })()}
        {confirmed ? (
          <span data-tone="result" className="desk-pill">
            <CheckIcon className="size-3.5" strokeWidth={2.5} /> Надіслано
          </span>
        ) : sending ? (
          <span className="shrink-0 text-(--desk-ink-2) text-xs">Надсилаю…</span>
        ) : card && !sent ? (
          <DeskBadge {...DESK_KIND[card.kind]} />
        ) : null}
      </header>
      <div
        ref={boxRef}
        className="relative"
        style={live ? undefined : { minHeight: height ?? 290 }}
      >
        {stopped ? (
          <p role="alert" className="p-4 text-(--desk-warn) text-sm">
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
              onAddImages={card && !sent && !outbound ? addFiles : undefined}
              onRemoveImage={card && !sent ? removePhoto : undefined}
              onAnswer={
                card && !sent
                  ? (text) => {
                      if (outbound) return DECISION_HINT;
                      if (isScopePreparingPhotos(photoScope))
                        return "Зачекай, вкладення ще завантажуються.";
                      if (hasFailedScopePhotos(photoScope))
                        return "Прибери або перезавантаж файл із помилкою.";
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
              onReady={setPageReady}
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
          scope={photoScope}
          numbered
          onRemove={(_id, index) => removePhoto(index)}
          className="border-(--desk-line-subtle) border-t px-3 py-3"
        />
      ) : null}
      {live && !stopped && card && !sent && outbound ? (
        <DecisionButtons
          onAnswer={(label) => {
            if (!answerCard(card, label)) return "Відповідь уже пішла.";
            setAnsweredKey(card.key);
            return undefined;
          }}
        />
      ) : live && !stopped && card && !sent && canComment ? (
        <CardVoiceBar
          owner={`inline:${page.pageId}`}
          active={visible && live && !stopped && !sent}
          leading={
            <PhotoPickButton
              scope={photoScope}
              environmentId={card.environmentId}
              icon="attach"
              className="size-8 rounded-[13px]"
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
      ) : live && !stopped && card && !sent && !outbound ? (
        <div className="min-h-12 border-(--desk-line-subtle) border-t md:min-h-11" />
      ) : null}
    </section>
  );
}

export function Chat({ visible }: { readonly visible: boolean }) {
  useLayoutEffect(() => setTalking(visible), [visible]);
  useEffect(() => {
    const consume = async () => {
      if (hasShareError(window.location)) {
        clearShareFromUrl();
        say("Не вдалося зберегти отриманий файл. Спробуй ще раз або додай через скріпку.", {
          tone: "error",
        });
        return;
      }
      const token = extractShareToken(window.location);
      if (!token) return;
      clearShareFromUrl();
      const payload = await consumeSharedPayload(token);
      if (!payload) return;
      if (payload.draftText) {
        deskChatTextStore.set((prev) => mergeSharedDraft(prev, payload.draftText));
      }
      if (payload.files.length > 0) {
        void addPhotosToScope(CHAT_MIC_OWNER, payload.files, {
          environmentId: chatStore.get()?.environmentId,
        });
      }
      if (payload.draftText || payload.files.length > 0) {
        cancelDictation(CHAT_MIC_OWNER);
        shareFocusPendingStore.set(true);
      }
      if (payload.droppedTooLarge > 0) {
        say(`Файл завеликий (макс. 50 МБ), пропущено: ${payload.droppedTooLarge}.`, {
          tone: "error",
        });
      }
      if (payload.droppedTooMany > 0) {
        say(`Можна додати не більше 6 файлів за раз (пропущено: ${payload.droppedTooMany}).`);
      } else if (
        payload.droppedCount > 0 &&
        payload.droppedTooLarge === 0 &&
        payload.droppedEmpty > 0
      ) {
        say(`Порожні файли пропущено (${payload.droppedEmpty}).`);
      } else if (
        payload.droppedCount > 0 &&
        payload.droppedTooLarge === 0 &&
        payload.droppedEmpty === 0
      ) {
        say(`Частину вкладень пропущено (${payload.droppedCount}).`);
      }
    };
    void consume();
    const onCheck = () => void consume();
    window.addEventListener("hashchange", onCheck);
    window.addEventListener("popstate", onCheck);
    window.addEventListener("pageshow", onCheck);
    document.addEventListener("visibilitychange", onCheck);
    return () => {
      window.removeEventListener("hashchange", onCheck);
      window.removeEventListener("popstate", onCheck);
      window.removeEventListener("pageshow", onCheck);
      document.removeEventListener("visibilitychange", onCheck);
    };
  }, []);

  const chat = useStore(chatStore);
  const state = useStore(deskStateStore);
  const skills = useStore(skillsStore);
  const parcels = useStore(parcelsStore);
  const online = useStore(onlineStore);
  const olderProblem = useStore(olderProblemStore);
  const pendingShareFocus = useStore(shareFocusPendingStore);
  const splashDone = useSyncExternalStore(subscribeSplash, isSplashDone, () => true);

  const entries = chat?.entries ?? [];
  const outgoing: DeskOutgoingMessage[] = unshownMessages(parcels, entries).map((parcel) => ({
    requestId: parcel.requestId,
    text: parcel.text,
    attachments: attachmentsOf(parcel.requestId),
    attachmentCount: parcel.attachmentCount,
    failed: parcel.failed,
    missingAttachments: hasMissingAttachments(parcel),
    arrivedAt: parcel.arrivedAt,
  }));

  const onResendOutgoing = (message: DeskOutgoingMessage) => {
    const parcel = parcels.find((item) => item.requestId === message.requestId);
    if (parcel) resendMessage(parcel);
  };

  const onEditOutgoing = (message: DeskOutgoingMessage) => {
    const parcel = parcels.find((item) => item.requestId === message.requestId);
    if (!parcel) return;
    const kept = attachmentsOf(parcel.requestId);
    if (kept.length > 0 && !restoreScopePhotos(CHAT_MIC_OWNER, kept)) return;
    takeParcelAttachments(parcel.requestId);
    if (parcel.text) {
      deskChatTextStore.set((prev) => (prev ? `${parcel.text}\n${prev}` : parcel.text));
    }
    forget(parcel.requestId);
  };

  // `inert` does not stop a page that he touched seconds ago. No honest page takes the caret, so
  // the first that does is closed.
  const onFocusLeave = () => {
    setTimeout(() => {
      const taker = document.activeElement;
      const id = taker instanceof HTMLIFrameElement ? (taker.dataset.pageId ?? null) : null;
      if (!canForbidFocus && id !== null && reachStore.get() !== id) {
        thievesStore.set((ids) => (ids.includes(id) ? ids : [...ids, id]));
        document.querySelector<HTMLTextAreaElement>("[data-optimus-input]")?.focus({
          preventScroll: true,
        });
      }
    });
  };

  return (
    <DeskChatView
      visible={visible}
      chat={chat}
      work={state?.work ?? []}
      online={online}
      olderProblem={olderProblem}
      onLoadOlder={loadOlder}
      outgoing={outgoing}
      onResendOutgoing={onResendOutgoing}
      onEditOutgoing={onEditOutgoing}
      photoScope={CHAT_MIC_OWNER}
      slashCatalog={skills}
      onSend={(text, attachments) => sendMessage(text, attachments)}
      renderInlinePage={(page, ctx) => (
        <InlinePage page={page} environmentId={ctx.environmentId} visible={ctx.visible} />
      )}
      pendingShareFocus={pendingShareFocus && splashDone}
      onShareFocusHandled={() => shareFocusPendingStore.set(false)}
      onFocusLeave={onFocusLeave}
    />
  );
}
