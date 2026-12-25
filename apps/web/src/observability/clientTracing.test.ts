import { it } from "@effect/vitest";
import { afterEach, describe, expect, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

import * as ClientTracer from "./clientTracer";
import { configureClientTracing, routeClientTracingTo } from "./clientTracing";

const preparedConnection = vi.hoisted(() => ({
  environmentId: "env-saved",
  httpBaseUrl: "http://10.0.0.7:3773/",
  httpAuthorization: { _tag: "Bearer" as const, token: "saved-token" },
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- fork test written before this rule; isolates one browser module.
vi.mock("../state/session", () => ({
  readPreparedConnection: () => preparedConnection,
}));

// The exporter waits for a connected environment's upload policy; both targets have one here.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- fork test written before this rule; isolates one browser module.
vi.mock("../state/browserTraceUpload", async () => {
  const { Atom } = await import("effect/reactivity");
  const policy = Atom.make({ gzip: false, sampleRoutineSpans: false });
  return { browserTraceUploadAtom: policy, environmentBrowserTraceUploadAtom: () => policy };
});

// The exporter listens for pagehide and parks unsent bodies in sessionStorage.
const pageWindow = () => {
  const stored = new Map<string, string>();
  return {
    addEventListener: () => {},
    removeEventListener: () => {},
    sessionStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    },
  };
};

const exportedRequest = (fetchMock: ReturnType<typeof vi.fn>, spanName: string) =>
  Effect.gen(function* () {
    yield* Effect.void.pipe(Effect.withSpan(spanName), Effect.provide(ClientTracer.layer));
    yield* Effect.promise(() =>
      vi.waitFor(() => expect(fetchMock).toHaveBeenCalled(), { timeout: 5_000 }),
    );
    const [input, init] = fetchMock.mock.calls[0] ?? [];
    const request = new Request(input, init);
    return { request, body: yield* Effect.promise(() => request.text()) };
  });

describe("client tracing", { concurrent: false }, () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, "window");
    vi.unstubAllGlobals();
  });

  it.effect("posts spans to the primary environment's trace route", () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        ...pageWindow(),
        location: { href: "http://127.0.0.1:3773/", origin: "http://127.0.0.1:3773" },
      },
    });

    return Effect.gen(function* () {
      yield* Effect.promise(() => configureClientTracing());
      const { request, body } = yield* exportedRequest(fetchMock, "test.primary.span");
      expect(request.url).toBe("http://127.0.0.1:3773/api/observability/v1/traces");
      expect(body).toContain("test.primary.span");
    });
  });

  it.effect("routes spans to a saved environment when the local environment is off", () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        ...pageWindow(),
        location: { href: "t3code://app/", origin: "t3code://app" },
        desktopBridge: { getLocalEnvironmentEnabled: () => false },
      },
    });

    return Effect.gen(function* () {
      yield* Effect.promise(() =>
        routeClientTracingTo(EnvironmentId.make(preparedConnection.environmentId)),
      );
      const { request, body } = yield* exportedRequest(fetchMock, "test.routed.span");
      expect(request.url).toBe("http://10.0.0.7:3773/api/observability/v1/traces");
      expect(request.headers.get("authorization")).toBe("Bearer saved-token");
      expect(request.credentials).not.toBe("include");
      expect(body).toContain("test.routed.span");
    });
  });
});
