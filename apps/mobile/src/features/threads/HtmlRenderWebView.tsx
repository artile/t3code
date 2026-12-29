import { ASSISTANT_CITATION_MAX_TEXT_LENGTH } from "@t3tools/contracts/assistantCitations";
import {
  HTML_RENDER_CITE_HEIGHT,
  htmlRenderCiteTop,
} from "@t3tools/client-runtime/html-render-citation";
import { shownCards } from "@t3tools/client-runtime/html-render-cards";
import { refusePhonePageMessage } from "@t3tools/client-runtime/html-render-phone-message";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { useNavigation } from "@react-navigation/native";
import {
  CommandId,
  MessageId,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT,
  HTML_RENDER_NATIVE_SELECTION_SCRIPT,
  readHtmlRenderSelection,
  htmlRenderFileName,
  htmlRenderFrameHeight,
  htmlRenderThemeFragment,
  htmlRenderThemeMessage,
  readHtmlRenderImageRequest,
  HTML_RENDER_THREAD_MESSAGE_ERRORS,
  readHtmlRenderThreadMessageRequest,
  type HtmlRenderReference,
  type HtmlRenderTheme,
} from "@t3tools/shared/htmlRender";
import { signedByPage } from "@t3tools/shared/cardSignature";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react-native";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Dimensions,
  Platform,
  Pressable,
  View,
  type ColorValue,
  type ViewInstance,
} from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import { useBarOverlap } from "../../components/ui/useBarInset";
import { SymbolView } from "../../components/ui/AppSymbol";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { DEFAULT_FOLLOW_UP_BEHAVIOR } from "../../lib/followUpBehavior";
import { mobileHtmlRenderTheme } from "../../lib/htmlRenderTheme";
import { appAtomRegistry } from "../../state/atom-registry";
import { readThreadShell, readThreadTurnItems } from "../../state/entities";
import { mobilePreferencesAtom } from "../../state/preferences";
import { useCutWebViewLoad } from "../../lib/useCutWebViewLoad";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { refreshAssetUrl, useAssetUrlState, useNewSession } from "../../state/assets";
import { enqueueThreadOutboxMessage } from "../../state/thread-outbox";
import { uuidv4 } from "../../lib/uuid";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { webViewDecelerationRate } from "../../lib/webViewDecelerationRate";

const ROW_BOTTOM_MARGIN = 8;
const ACTION_ROW_HEIGHT = 32;
const FULL_SCREEN_GUTTER = 16;

export function htmlRenderRowHeight(frameHeight: number) {
  return ACTION_ROW_HEIGHT + frameHeight + ROW_BOTTOM_MARGIN;
}

export function useHtmlRenderTheme() {
  const { themeId, themeAppearance, themeVariables, systemColorsActive } =
    useAppearancePreferences();
  return mobileHtmlRenderTheme({
    themeId,
    appearance: themeAppearance,
    variables: themeVariables,
    systemColors: systemColorsActive,
    platform: Platform.OS,
  });
}

function postTheme(view: WebView<object> | null, theme: HtmlRenderTheme) {
  view?.injectJavaScript(
    `window.postMessage(${JSON.stringify(htmlRenderThemeMessage(theme))}, "*"); true;`,
  );
}

const OVERFLOW_MESSAGE_TYPE = "t3-html-render-overflow";
const DYNAMIC_MAX_HEIGHT = 6_000;

const OVERFLOW_SCRIPT = `(function(){window.__T3_OUI_BRIDGE__=true;var last,lastH=0,sentReady=false;function measureH(){var d=document.documentElement,b=document.body;var sh=Math.max(d.scrollHeight,b?b.scrollHeight:0);var rh=b?Math.ceil(b.getBoundingClientRect().height):sh;return Math.ceil(sh>window.innerHeight+1?sh:Math.min(sh,Math.max(rh,80)));}function report(){var d=document.documentElement,b=document.body;var x=Math.max(d.scrollWidth,b?b.scrollWidth:0)>window.innerWidth+1,y=Math.max(d.scrollHeight,b?b.scrollHeight:0)>window.innerHeight+1,h=measureH(),o=x+","+y+","+h;if(o===last&&sentReady)return;last=o;sentReady=true;lastH=h;window.ReactNativeWebView.postMessage(JSON.stringify({type:${JSON.stringify(OVERFLOW_MESSAGE_TYPE)},x:x,y:y,height:h,ready:true}));}requestAnimationFrame(report);if(window.ResizeObserver){var r=new ResizeObserver(report);r.observe(document.documentElement);if(document.body)r.observe(document.body);}window.addEventListener("resize",report);})();true;`;

type Overflow = {
  readonly x: boolean;
  readonly y: boolean;
  readonly height?: number;
  readonly ready?: boolean;
};

const NO_OVERFLOW: Overflow = { x: false, y: false };

function readOverflowMessage(message: unknown): Overflow | null {
  if (
    typeof message !== "object" ||
    message === null ||
    !("type" in message) ||
    message.type !== OVERFLOW_MESSAGE_TYPE ||
    !("x" in message) ||
    typeof message.x !== "boolean" ||
    !("y" in message) ||
    typeof message.y !== "boolean"
  ) {
    return null;
  }
  const height =
    "height" in message && typeof message.height === "number" && Number.isFinite(message.height)
      ? Math.max(80, Math.min(Math.ceil(message.height), DYNAMIC_MAX_HEIGHT))
      : undefined;
  const ready = "ready" in message && message.ready === true ? true : undefined;
  return {
    x: message.x,
    y: message.y,
    ...(height !== undefined ? { height } : {}),
    ...(ready !== undefined ? { ready } : {}),
  };
}

const OUI_MOBILE_DRAFTS = new Map<string, string>();
const OUI_MOBILE_DRAFT_MAX_ENTRIES = 64;

type OuiRpcRequest = {
  readonly id?: string | number;
  readonly method: string;
  readonly params?: Record<string, unknown>;
};

function readOuiRpcRequest(message: unknown): OuiRpcRequest | null {
  if (
    typeof message !== "object" ||
    message === null ||
    !("jsonrpc" in message) ||
    message.jsonrpc !== "2.0" ||
    !("method" in message) ||
    typeof message.method !== "string"
  ) {
    return null;
  }
  const hasId =
    "id" in message && (typeof message.id === "string" || typeof message.id === "number");
  if (!hasId && !message.method.startsWith("oui/draft-")) {
    return null;
  }
  const params =
    "params" in message && typeof message.params === "object" && message.params !== null
      ? (message.params as Record<string, unknown>)
      : undefined;
  return {
    ...(hasId ? { id: message.id as string | number } : {}),
    method: message.method,
    ...(params ? { params } : {}),
  };
}

function postRpcReply(
  view: WebView<object> | null,
  id: string | number | undefined,
  reply:
    | { readonly ok: true; readonly result?: Record<string, unknown> }
    | { readonly error: string },
) {
  if (id === undefined) return;
  const payload =
    "ok" in reply
      ? { jsonrpc: "2.0", id, result: reply.result ?? {} }
      : { jsonrpc: "2.0", id, error: { code: -32000, message: reply.error } };
  view?.injectJavaScript(`window.postMessage(${JSON.stringify(payload)}, "*"); true;`);
}

function parseMessage(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

function imagePreviewSource(message: unknown): FilePreviewSource | null {
  const request = readHtmlRenderImageRequest(message);
  if (request === undefined) return null;
  const gallery = request.images.map((image) => ({
    kind: "image" as const,
    uri: image.src,
    name: image.name,
  }));
  const selected = gallery[request.index];
  return selected ? { ...selected, gallery } : null;
}

const withoutFragment = (url: string) => url.split("#", 1)[0];

export function HtmlRenderWebView(props: {
  readonly uri: string;
  readonly title: string;
  readonly environmentId?: EnvironmentId | undefined;
  readonly threadId?: ThreadId | undefined;
  readonly attachmentId?: string | undefined;
  readonly cardName?: string | undefined;
  readonly onCite?: ((text: string) => boolean) | undefined;
  readonly onContentHeight?: ((height: number) => void) | undefined;
  readonly nested: boolean;
  readonly onLoad?: () => void;
  readonly onLoadError?: () => void;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const [selected, setSelected] = useState("");
  const barOverlap = useBarOverlap();
  const [citeTop, setCiteTop] = useState(8);
  const container = useRef<ViewInstance>(null);
  const theme = useHtmlRenderTheme();
  const openLink = useOpenPullRequest();
  const [initialTheme] = useState(theme);
  const [generation, setGeneration] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [overflow, setOverflow] = useState(NO_OVERFLOW);
  const [preview, setPreview] = useState<FilePreviewSource | null>(null);
  const webView = useRef<WebView<object>>(null);
  const crashes = useRef(0);
  const shownTheme = useRef<HtmlRenderTheme | null>(null);
  const source = useMemo(
    () => ({ uri: props.uri + htmlRenderThemeFragment(initialTheme) }),
    [props.uri, initialTheme],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- posts theme changes into the already loaded WebView
  useEffect(() => {
    if (shownTheme.current === null || shownTheme.current === theme) return;
    shownTheme.current = theme;
    postTheme(webView.current, theme);
  }, [theme]);
  const restart = () => {
    crashes.current += 1;
    if (crashes.current > 1) {
      props.onLoadError?.();
      return;
    }
    setSelected("");
    shownTheme.current = null;
    setLoaded(false);
    setOverflow(NO_OVERFLOW);
    setGeneration((value) => value + 1);
  };
  const touchedAt = useRef<number | null>(null);
  const thread =
    props.environmentId && props.threadId
      ? { environmentId: props.environmentId, threadId: props.threadId }
      : null;
  const cutLoad = useCutWebViewLoad(() => props.onLoadError?.());
  const scrollable = !props.nested || overflow.x || overflow.y;
  return (
    <View
      ref={container}
      collapsable={false}
      // Touches on the page reach its container too. Nothing in the page can make one.
      onTouchStart={() => {
        touchedAt.current = Date.now();
      }}
      style={
        props.nested
          ? { flex: 1 }
          : {
              flex: 1,
              paddingHorizontal: FULL_SCREEN_GUTTER,
              backgroundColor: theme.variables["--background"],
            }
      }
    >
      <WebView<object>
        key={generation}
        ref={webView}
        source={source}
        accessibilityLabel={props.title}
        style={{ flex: 1, backgroundColor: "transparent" }}
        allowsInlineMediaPlayback
        contentInsetAdjustmentBehavior={props.nested ? "never" : "automatic"}
        bounces={!props.nested}
        showsVerticalScrollIndicator={!props.nested}
        showsHorizontalScrollIndicator={!props.nested}
        scrollEnabled={scrollable}
        decelerationRate={webViewDecelerationRate}
        // Android's patched WebView always keeps horizontal drags. Only pages
        // with vertical overflow hold vertical drags until they reach an edge.
        nestedScrollEnabled={props.nested && overflow.y}
        overScrollMode={props.nested ? "never" : "always"}
        // iOS asks about subframes too, and the default list cancels srcdoc iframes.
        originWhitelist={["http://*", "https://*", "about:srcdoc"]}
        onShouldStartLoadWithRequest={(request) =>
          request.isTopFrame === false ||
          withoutFragment(request.url) === withoutFragment(props.uri)
        }
        onOpenWindow={(event) => {
          const url = event.nativeEvent.targetUrl;
          if (/^https?:/i.test(url)) void openLink(url);
        }}
        onLoadStart={cutLoad.handleLoadStart}
        onLoadProgress={cutLoad.handleLoadProgress}
        onLoad={(event) => void (event.nativeEvent.loading || props.onLoad?.())}
        onLoadEnd={() => {
          cutLoad.handleLoadEnd();
          setLoaded(true);
          shownTheme.current = theme;
          if (theme !== initialTheme) postTheme(webView.current, theme);
        }}
        onError={props.onLoadError}
        onHttpError={props.onLoadError}
        onContentProcessDidTerminate={restart}
        onRenderProcessGone={restart}
        injectedJavaScript={
          (props.nested ? OVERFLOW_SCRIPT : "") +
          HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT +
          HTML_RENDER_NATIVE_SELECTION_SCRIPT
        }
        onMessage={(event: WebViewMessageEvent) => {
          const message = parseMessage(event.nativeEvent.data);
          const rpc = readOuiRpcRequest(message);
          if (rpc !== null) {
            const request = readHtmlRenderThreadMessageRequest(message);
            if (request !== undefined) {
              const refuse = (error: string) =>
                postRpcReply(webView.current, request.id, { error });
              if ("error" in request) {
                refuse(request.error);
                return;
              }
              const cards = {
                waiting: thread === null ? undefined : readThreadShell(thread)?.source.waitingCards,
                shown: thread === null ? [] : shownCards(readThreadTurnItems(thread)),
              };
              const refusal = refusePhonePageMessage({
                text: request.text,
                page: props,
                cards,
                touchedAt: touchedAt.current,
                now: Date.now(),
              });
              if (refusal !== undefined) {
                refuse(refusal);
                return;
              }
              if (request.kind === "compose") {
                if (props.onCite?.(request.text))
                  postRpcReply(webView.current, request.id, { ok: true });
                else refuse(HTML_RENDER_THREAD_MESSAGE_ERRORS.composerBusy);
                return;
              }
              if (thread === null) {
                refuse(HTML_RENDER_THREAD_MESSAGE_ERRORS.noThread);
                return;
              }
              // One touch is one message.
              touchedAt.current = null;
              const text = signedByPage(request.text.trim(), props, cards);
              const prefsResult = appAtomRegistry.get(mobilePreferencesAtom);
              const followUpBehavior = AsyncResult.isSuccess(prefsResult)
                ? (prefsResult.value.followUpBehavior ?? DEFAULT_FOLLOW_UP_BEHAVIOR)
                : DEFAULT_FOLLOW_UP_BEHAVIOR;
              void enqueueThreadOutboxMessage({
                ...thread,
                messageId: MessageId.make(uuidv4()),
                commandId: CommandId.make(uuidv4()),
                text,
                answersPage: true,
                attachments: [],
                dispatchMode: followUpBehavior,
                createdAt: new Date().toISOString(),
              }).then(
                () => postRpcReply(webView.current, rpc.id, { ok: true }),
                (err) =>
                  postRpcReply(webView.current, rpc.id, {
                    error: err instanceof Error ? err.message : "send_failed",
                  }),
              );
              return;
            }
            if (rpc.method === "ui/open-link") {
              const url = typeof rpc.params?.url === "string" ? rpc.params.url : "";
              if (/^https?:/i.test(url)) {
                void openLink(url);
                postRpcReply(webView.current, rpc.id, { ok: true });
              } else {
                postRpcReply(webView.current, rpc.id, { error: "invalid_url" });
              }
              return;
            }
            if (rpc.method.startsWith("oui/draft-")) {
              const rawKey =
                typeof rpc.params?.key === "string" ? rpc.params.key.slice(0, 160) : "";
              const scope =
                props.environmentId && props.threadId
                  ? `${props.environmentId}:${props.threadId}`
                  : "global";
              const key = rawKey ? `${scope}:${rawKey}` : "";
              if (rpc.method === "oui/draft-get") {
                const value = key ? (OUI_MOBILE_DRAFTS.get(key) ?? null) : null;
                postRpcReply(webView.current, rpc.id, { ok: true, result: { value } });
              } else if (
                rpc.method === "oui/draft-set" &&
                key &&
                typeof rpc.params?.value === "string" &&
                rpc.params.value.length <= 16_384
              ) {
                if (
                  OUI_MOBILE_DRAFTS.size >= OUI_MOBILE_DRAFT_MAX_ENTRIES &&
                  !OUI_MOBILE_DRAFTS.has(key)
                ) {
                  const first = OUI_MOBILE_DRAFTS.keys().next().value;
                  if (first !== undefined) OUI_MOBILE_DRAFTS.delete(first);
                }
                OUI_MOBILE_DRAFTS.set(key, rpc.params.value);
              } else if (rpc.method === "oui/draft-clear" && key) {
                OUI_MOBILE_DRAFTS.delete(key);
              }
              return;
            }
            return;
          }
          const image = imagePreviewSource(message);
          if (image !== null) {
            setPreview(image);
            return;
          }
          const selection = readHtmlRenderSelection(message);
          if (selection !== undefined) setSelected(selection?.text ?? "");
          if (selection && props.nested) {
            container.current?.measureInWindow((_x, top, _width, height) =>
              setCiteTop(
                htmlRenderCiteTop({
                  selection,
                  frame: { top, height },
                  screen: { top: 0, height: Dimensions.get("window").height },
                }),
              ),
            );
          }
          const next = props.nested ? readOverflowMessage(message) : null;
          if (next !== null) {
            if (next.ready && !loaded) setLoaded(true);
            if (next.height !== undefined) props.onContentHeight?.(next.height);
            setOverflow({ x: next.x, y: next.y });
          }
        }}
      />
      <FilePreviewModal source={preview} onRequestClose={() => setPreview(null)} />
      {props.onCite && selected ? (
        <Pressable
          accessibilityRole="button"
          className="absolute right-3 justify-center rounded-lg bg-card px-4 py-2"
          style={{
            top: props.nested ? citeTop : barOverlap + 8,
            minHeight: HTML_RENDER_CITE_HEIGHT,
          }}
          onPress={() => {
            if (selected.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH) {
              Dialog.alert(
                gt`Quote is too long`,
                gt`Select up to ${{ max: ASSISTANT_CITATION_MAX_TEXT_LENGTH.toLocaleString(locale) }} characters to cite.`,
              );
              return;
            }
            if (props.onCite?.(selected)) setSelected("");
          }}
        >
          <Text className="text-foreground">{gt({
            context: "verb, quote selected text",
          })`Cite`}</Text>
        </Pressable>
      ) : null}
      {loaded ? null : (
        <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
          <AppActivityIndicator />
        </View>
      )}
    </View>
  );
}

/** Mounted only for a page that failed: a thread can show many that need not follow the connection. */
function NewSessionListener(props: {
  readonly environmentId: EnvironmentId;
  readonly onSession: () => void;
}) {
  useNewSession(props.environmentId, props.onSession);
  return null;
}

export function ThreadHtmlRender(props: {
  readonly onCite?: ((text: string) => boolean) | undefined;
  readonly onContentHeight?: ((height: number) => void) | undefined;
  readonly measuredHeight?: number | undefined;
  readonly citeItemId: string | undefined;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly render: HtmlRenderReference;
  readonly frameWidth: number;
  readonly iconColor: ColorValue;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { attachmentId, title } = props.render;
  const height = props.measuredHeight ?? htmlRenderFrameHeight(props.render, props.frameWidth);
  const fileName = htmlRenderFileName(title);
  const resource = {
    _tag: "attachment" as const,
    attachmentId,
    fileName,
    mimeType: "text/html",
    disposition: "inline" as const,
  };
  const asset = useAssetUrlState(props.environmentId, resource);
  const refresh = () => refreshAssetUrl(props.environmentId, resource).catch(() => null);
  // Signed URLs are re-minted periodically; following them would reload the page.
  const [uri, setUri] = useState<string | null>(null);
  if (uri === null && asset._tag === "Success") setUri(asset.url);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retried = useRef(false);
  const handleLoadError = () => {
    if (retried.current) {
      setFailed(true);
      return;
    }
    retried.current = true;
    void refresh().then((next) => {
      setFailed(next === null);
      if (next === null) return;
      if (next !== uri) setUri(next);
      else setAttempt((value) => value + 1);
    });
  };
  const reload = () => {
    retried.current = false;
    setFailed(false);
    if (uri === null) void refresh().then((next) => next !== null && setUri(next));
  };

  return (
    <View style={{ marginBottom: ROW_BOTTOM_MARGIN }}>
      <View style={{ height: ACTION_ROW_HEIGHT }} className="flex-row items-start justify-end">
        {uri !== null && !failed ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Open ${{ title }}`}
            hitSlop={8}
            className="h-7 w-7 items-center justify-center rounded-full border border-border/60 bg-card/80"
            onPress={() =>
              navigation.navigate("ThreadAttachment", {
                environmentId: String(props.environmentId),
                threadId: String(props.threadId),
                attachmentId,
                name: fileName,
                mimeType: "text/html",
                sizeBytes: "0",
                htmlRender: "1",
                ...(props.citeItemId ? { citeItemId: props.citeItemId } : {}),
              })
            }
          >
            <SymbolView
              name="arrow.up.left.and.arrow.down.right"
              size={12}
              tintColor={props.iconColor}
              type="monochrome"
            />
          </Pressable>
        ) : null}
      </View>
      <View style={{ height }}>
        {uri !== null && !failed ? (
          <HtmlRenderWebView
            key={`${uri}:${attempt}`}
            uri={uri}
            title={title}
            environmentId={props.environmentId}
            threadId={props.threadId}
            attachmentId={attachmentId}
            cardName={props.render.card?.name}
            onCite={props.onCite}
            onContentHeight={props.onContentHeight}
            nested
            onLoadError={handleLoadError}
          />
        ) : failed || asset._tag === "Failure" ? (
          <>
            {failed ? (
              <NewSessionListener
                environmentId={props.environmentId}
                onSession={() => {
                  retried.current = false;
                  handleLoadError();
                }}
              />
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Reload ${{ title }}`}
              className="flex-1 items-center justify-center"
              onPress={reload}
            >
              <Text className="text-sm text-foreground-muted">
                <T>Page unavailable</T>
              </Text>
            </Pressable>
          </>
        ) : (
          <View className="flex-1 items-center justify-center">
            <AppActivityIndicator />
          </View>
        )}
      </View>
    </View>
  );
}
