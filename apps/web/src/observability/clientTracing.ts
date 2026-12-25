import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Scope from "effect/Scope";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as OtlpExporter from "effect/observability/OtlpExporter";
import * as OtlpSerialization from "effect/observability/OtlpSerialization";

import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { layerRemoteHttpClient } from "@t3tools/client-runtime/rpc";
import { settleAsyncResult, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { safeErrorLogAttributes } from "@t3tools/client-runtime/errors";
import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary";
import { releaseChannelOf, releaseResourceAttributes } from "@t3tools/shared/releaseResource";
import {
  browserTraceUploadAtom,
  environmentBrowserTraceUploadAtom,
} from "../state/browserTraceUpload";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { makeBrowserTraceExporter } from "./browserTraceExporter";
import * as ClientTracer from "./clientTracer";
import * as PrimaryEnvironmentHttpLayer from "../environments/primary/httpLayer";
import { isElectron } from "../env";
import { isLocalEnvironmentDisabled } from "../localEnvironment";
import { readPreparedConnection } from "../state/session";
import { APP_VERSION } from "~/branding";

const DEFAULT_EXPORT_INTERVAL_MS = 1_000;
const OTLP_TRACES_PATH = "/api/observability/v1/traces";
interface NavigatorUserAgentData {
  readonly platform: string;
  readonly mobile: boolean;
  readonly brands: ReadonlyArray<{ readonly brand: string; readonly version: string }>;
}

/**
 * The `browser.*` and `user_agent.original` attributes the OpenTelemetry browser
 * resource detector reports. `userAgentData` exists only in Chromium, which
 * includes the desktop app.
 */
const browserResourceAttributes = (): Record<string, unknown> => {
  if (typeof navigator === "undefined") return {};
  const userAgentData = (navigator as Navigator & { userAgentData?: NavigatorUserAgentData })
    .userAgentData;
  return {
    "user_agent.original": navigator.userAgent,
    "browser.language": navigator.language,
    ...(userAgentData && {
      "browser.platform": userAgentData.platform,
      "browser.mobile": userAgentData.mobile,
      "browser.brands": userAgentData.brands.map(({ brand, version }) => `${brand} ${version}`),
    }),
  };
};

// PR previews can't mark themselves in APP_VERSION without breaking the version-skew check against the server.
const RELEASE_CHANNEL =
  import.meta.env.DEV || import.meta.env.VITE_RELEASE_CHANNEL === "dev"
    ? "dev"
    : import.meta.env.VITE_RELEASE_CHANNEL === "preview"
      ? "preview"
      : releaseChannelOf(APP_VERSION);
const CLIENT_TRACING_RESOURCE = {
  serviceName: "t3code-web",
  attributes: {
    "service.namespace": "t3code",
    "service.instance.id": ClientTracer.serviceInstanceId,
    ...releaseResourceAttributes(RELEASE_CHANNEL),
    "service.runtime": "t3-web",
    "t3code.client.surface": isElectron ? "desktop" : "web",
    "service.version": APP_VERSION,
    ...browserResourceAttributes(),
  },
} as const;

const layerExporterSupport = Layer.mergeAll(
  OtlpExporter.layerFlusher,
  OtlpSerialization.layerJson,
  Layer.succeed(HttpClient.TracerDisabledWhen, () => true),
);

interface ClientTracingTarget {
  readonly url: string;
  readonly headers?: Record<string, string>;
  readonly layerHttp: Layer.Layer<HttpClient.HttpClient>;
  /** Saved environment whose upload policy gates the export; the primary one when absent. */
  readonly environmentId?: EnvironmentId;
}

let activeRuntime: ManagedRuntime.ManagedRuntime<never, never> | null = null;
let activeScope: Scope.Closeable | null = null;
let activeConfigKey: string | null = null;
let pendingConfiguration = Promise.resolve();

export function configureClientTracing(): Promise<void> {
  if (activeConfigKey !== null) {
    return pendingConfiguration;
  }
  pendingConfiguration = pendingConfiguration.finally(() =>
    applyClientTracingConfig({
      url: resolvePrimaryEnvironmentHttpUrl(OTLP_TRACES_PATH),
      layerHttp: PrimaryEnvironmentHttpLayer.layer,
    }),
  );
  return pendingConfiguration;
}

/**
 * Fork: a desktop with its local environment off talks only to saved environments, so the
 * root route never configures tracing and every span was dropped. Send spans to the
 * environment of the thread on screen instead. DPoP environments need a fresh proof per
 * request, so they stay untraced.
 */
export function routeClientTracingTo(environmentId: EnvironmentId): Promise<void> {
  if (!isLocalEnvironmentDisabled()) return pendingConfiguration;
  const prepared = readPreparedConnection(environmentId);
  const authorization = prepared?.httpAuthorization ?? null;
  if (prepared === null || authorization?._tag === "Dpop") return pendingConfiguration;
  const target: ClientTracingTarget = {
    environmentId,
    url: new URL(OTLP_TRACES_PATH, prepared.httpBaseUrl).toString(),
    ...(authorization?._tag === "Bearer"
      ? { headers: { authorization: `Bearer ${authorization.token}` } }
      : {}),
    layerHttp: Layer.merge(
      layerRemoteHttpClient((input, init) => globalThis.fetch(input, init)),
      Layer.succeed(FetchHttpClient.RequestInit, {
        credentials: authorization === null ? "include" : "omit",
      }),
    ),
  };
  pendingConfiguration = pendingConfiguration.finally(() => applyClientTracingConfig(target));
  return pendingConfiguration;
}

async function applyClientTracingConfig(target: ClientTracingTarget): Promise<void> {
  const otlpTracesUrl = target.url;
  const exportIntervalMs = DEFAULT_EXPORT_INTERVAL_MS;
  const nextConfigKey = `${otlpTracesUrl}|${exportIntervalMs}|${target.headers?.authorization ?? ""}`;

  if (activeConfigKey === nextConfigKey && ClientTracer.hasDelegate()) {
    return;
  }

  activeConfigKey = nextConfigKey;

  const previousRuntime = activeRuntime;
  const previousScope = activeScope;

  ClientTracer.setDelegate(null);
  activeRuntime = null;
  activeScope = null;

  await disposeTracerRuntime(previousRuntime, previousScope);

  const runtime = ManagedRuntime.make(Layer.merge(target.layerHttp, layerExporterSupport));
  const scope = runtime.runSync(Scope.make());

  const delegateResult = await settleAsyncResult(() =>
    runtime.runPromiseExit(
      Scope.provide(scope)(
        makeBrowserTraceExporter({
          url: otlpTracesUrl,
          exportIntervalMs,
          subscribe: (update) =>
            appAtomRegistry.subscribe(
              target.environmentId === undefined
                ? browserTraceUploadAtom
                : environmentBrowserTraceUploadAtom(target.environmentId),
              update,
              { immediate: true },
            ),
          subscribePageHidden: (update) => {
            const hide = () => update(true);
            const show = () => update(false);
            window.addEventListener("pagehide", hide);
            window.addEventListener("pageshow", show);
            return () => {
              window.removeEventListener("pagehide", hide);
              window.removeEventListener("pageshow", show);
            };
          },
          storage: window.sessionStorage,
          resource: CLIENT_TRACING_RESOURCE,
          ...(target.headers ? { headers: target.headers } : {}),
        }),
      ),
    ),
  );
  if (delegateResult._tag === "Failure") {
    await disposeTracerRuntime(runtime, scope);

    const error = squashAtomCommandFailure(delegateResult);
    const tracesUrl = new URL(otlpTracesUrl);
    console.warn("Failed to configure client tracing exporter", {
      scheme: tracesUrl.protocol.replace(/:$/, ""),
      host: tracesUrl.hostname,
      port: tracesUrl.port || undefined,
      exportIntervalMs,
      ...safeErrorLogAttributes(error),
    });
    return;
  }

  ClientTracer.setDelegate(delegateResult.value);
  activeRuntime = runtime;
  activeScope = scope;
}

async function disposeTracerRuntime(
  runtime: ManagedRuntime.ManagedRuntime<never, never> | null,
  scope: Scope.Closeable | null,
): Promise<void> {
  if (runtime === null || scope === null) {
    return;
  }

  await settleAsyncResult(() => runtime.runPromiseExit(Scope.close(scope, Exit.void)));
  runtime.dispose();
}
