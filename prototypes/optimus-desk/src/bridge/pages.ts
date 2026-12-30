// oxlint-disable effecttsgo/global-fetch -- streams the body with a size limit, on the desk's Promise side
// The HTML of the pages agents show, through T3's signed asset URLs.
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { resolveAssetUrl } from "../../../../packages/client-runtime/src/state/assetUrlMinter.ts";
import type { Host, Reach } from "./host.ts";
import { request } from "./machine.ts";

/** T3 stores no page above 25 MiB. */
const MAX_PAGE_BYTES = 26 * 1024 * 1024;
const MAX_CACHED_CHARS = 60 * 1024 * 1024;

const download = async (url: string, headers: Record<string, string>) => {
  const response = await fetch(url, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status === 404) return null;
  const type = response.headers.get("content-type") ?? "";
  if (!response.ok || response.body === null || !type.startsWith("text/html")) {
    await response.body?.cancel();
    throw new Error(`T3 answered ${response.status} for a page.`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_PAGE_BYTES) throw new Error("The page is too big.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
};

async function fetchPage(reach: Reach, host: Host, attachmentId: string) {
  const { relativeUrl } = await reach.run(
    host,
    request(WS_METHODS.assetsCreateUrl, {
      resource: {
        _tag: "attachment",
        attachmentId,
        fileName: "page.html",
        mimeType: "text/html",
        disposition: "inline",
      },
    }),
  );
  const url = resolveAssetUrl(host.machine.httpBaseUrl, relativeUrl);
  const prepared = await reach.run(host, SubscriptionRef.get(host.machine.supervisor.prepared));
  if (url === null || Option.isNone(prepared)) throw new Error("No address for a page.");
  return download(url, { ...prepared.value.socketHeaders });
}

/** A page never changes under its id, so one download serves everybody who opens it. */
export function makePageCache(reach: Reach) {
  const pages = new Map<string, { readonly html: Promise<string | null>; size: number }>();
  const trim = (newest: string) => {
    let total = 0;
    for (const { size } of pages.values()) total += size;
    for (const [key, { size }] of pages) {
      if (total <= MAX_CACHED_CHARS || key === newest) return;
      total -= size;
      pages.delete(key);
    }
  };
  const load = (host: Host, pageId: string): Promise<string | null> => {
    const key = `${host.machine.environmentId}:${pageId}`;
    const page = pages.get(key) ?? { html: fetchPage(reach, host, pageId), size: 0 };
    // The one asked for last goes to the end, away from the trim.
    pages.delete(key);
    pages.set(key, page);
    page.html.then(
      (html) => {
        page.size = html?.length ?? 0;
        if (html === null) pages.delete(key);
        else trim(key);
      },
      () => pages.delete(key),
    );
    return page.html;
  };
  load.clearEnvironment = (environmentId: string) => {
    const prefix = `${environmentId}:`;
    for (const key of pages.keys()) if (key.startsWith(prefix)) pages.delete(key);
  };
  return load;
}
