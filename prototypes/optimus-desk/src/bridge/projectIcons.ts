// oxlint-disable effecttsgo/global-fetch, effecttsgo/node-builtin-import -- downloads project favicons with a size limit on the desk's Promise side
import * as NodeCrypto from "node:crypto";
import type { OrchestrationV2ShellSnapshot } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { isProjectFaviconFallbackUrl } from "@t3tools/shared/projectFavicon";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { deriveDeskProjectMonogram } from "../../../../packages/optimus-desk-ui/src/projectIcon.ts";
import { resolveAssetUrl } from "../../../../packages/client-runtime/src/state/assetUrlMinter.ts";
import {
  type DeskProjectIconSpec,
  type ProjectIconAsset,
  projectIconPath,
} from "../shared/protocol.ts";
import type { Host, Reach } from "./host.ts";
import { request } from "./machine.ts";

type ShellProject = OrchestrationV2ShellSnapshot["projects"][number];

const MAX_ICON_BYTES = 512 * 1024;
const MAX_CACHED_ICONS = 256;

const ALLOWED_IMAGE_TYPE =
  /^image\/(?:png|svg\+xml|webp|x-icon|vnd\.microsoft\.icon|jpeg|gif|avif)\b/i;

type CacheEntry =
  | {
      readonly state: "loading";
      readonly signature: string;
      readonly promise: Promise<ProjectIconAsset | null>;
    }
  | {
      readonly state: "ready";
      readonly signature: string;
      readonly asset: ProjectIconAsset;
      readonly hash: string;
    }
  | {
      readonly state: "none";
      readonly signature: string;
    };

function signatureOf(project: ShellProject): string {
  return `${project.workspaceRoot}\0${project.faviconPath ?? ""}`;
}

async function downloadIcon(
  url: string,
  headers: Record<string, string>,
): Promise<ProjectIconAsset | null> {
  const response = await fetch(url, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 404 || response.status === 204) {
    await response.body?.cancel();
    return null;
  }
  const rawType = (response.headers.get("content-type") ?? "").split(";")[0]?.trim() ?? "";
  if (!response.ok || response.body === null || !ALLOWED_IMAGE_TYPE.test(rawType)) {
    await response.body?.cancel();
    return null;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_ICON_BYTES) {
      await response.body.cancel();
      return null;
    }
    chunks.push(chunk);
  }
  if (size === 0) return null;
  return { bytes: Buffer.concat(chunks), contentType: rawType };
}

async function fetchProjectFavicon(
  reach: Reach,
  host: Host,
  project: ShellProject,
): Promise<ProjectIconAsset | null> {
  const { relativeUrl } = await reach.run(
    host,
    request(WS_METHODS.assetsCreateUrl, {
      resource: {
        _tag: "project-favicon",
        cwd: project.workspaceRoot,
        ...(project.faviconPath ? { path: project.faviconPath } : {}),
      },
    }),
  );
  if (isProjectFaviconFallbackUrl(relativeUrl)) return null;
  const url = resolveAssetUrl(host.machine.httpBaseUrl, relativeUrl);
  const prepared = await reach.run(host, SubscriptionRef.get(host.machine.supervisor.prepared));
  if (url === null || Option.isNone(prepared)) return null;
  return downloadIcon(url, { ...prepared.value.socketHeaders });
}

export function makeProjectIconCache(reach: Reach, onChange: () => void) {
  const cache = new Map<string, CacheEntry>();

  const trim = () => {
    while (cache.size > MAX_CACHED_ICONS) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) return;
      cache.delete(oldest);
    }
  };

  const startFetch = (host: Host, project: ShellProject): Promise<ProjectIconAsset | null> => {
    const key = `${host.machine.environmentId}:${project.id}`;
    const signature = signatureOf(project);
    const existing = cache.get(key);
    if (existing && existing.signature === signature) {
      if (existing.state === "ready") return Promise.resolve(existing.asset);
      if (existing.state === "none") return Promise.resolve(null);
      return existing.promise;
    }
    const promise = fetchProjectFavicon(reach, host, project).then(
      (asset) => {
        const current = cache.get(key);
        if (current?.state !== "loading" || current.signature !== signature) return asset;
        if (asset === null) {
          cache.set(key, { state: "none", signature });
          return null;
        }
        const hash = NodeCrypto.createHash("sha256").update(asset.bytes).digest("hex").slice(0, 10);
        cache.set(key, { state: "ready", signature, asset, hash });
        trim();
        onChange();
        return asset;
      },
      () => {
        const current = cache.get(key);
        if (current?.state === "loading" && current.signature === signature) {
          cache.delete(key);
        }
        return null;
      },
    );
    cache.set(key, { state: "loading", signature, promise });
    trim();
    return promise;
  };

  const resolve = (
    host: Host | undefined,
    projectId: string | undefined,
    fallbackLabel: string,
  ): DeskProjectIconSpec => {
    const project =
      projectId && host?.shells?.projects
        ? host.shells.projects.find((candidate) => candidate.id === projectId)
        : undefined;
    if (!project) return deriveDeskProjectMonogram(fallbackLabel);
    if (project.projectIcon) {
      if (project.projectIcon.kind === "lucide") {
        return {
          kind: "lucide",
          name: project.projectIcon.name,
          color: project.projectIcon.color,
        };
      }
      if (project.projectIcon.kind === "emoji") {
        return { kind: "emoji", emoji: project.projectIcon.emoji };
      }
      if (project.projectIcon.kind === "monogram") {
        return {
          kind: "monogram",
          text: project.projectIcon.text,
          color: project.projectIcon.color,
        };
      }
    }
    if (host && host.problem === null) {
      const key = `${host.machine.environmentId}:${project.id}`;
      const signature = signatureOf(project);
      const entry = cache.get(key);
      if (entry && entry.signature === signature) {
        if (entry.state === "ready") {
          return {
            kind: "image",
            src: projectIconPath(host.machine.environmentId, project.id, entry.hash),
          };
        }
        if (entry.state === "none") {
          return deriveDeskProjectMonogram(project.title);
        }
      } else {
        void startFetch(host, project);
      }
    }
    return deriveDeskProjectMonogram(project.title);
  };

  const load = async (
    host: Host | undefined,
    projectId: string,
  ): Promise<ProjectIconAsset | null> => {
    if (!host) return null;
    const key = `${host.machine.environmentId}:${projectId}`;
    const cached = cache.get(key);
    if (cached?.state === "ready") return cached.asset;
    if (cached?.state === "loading") return cached.promise;
    const project = host.shells?.projects.find((candidate) => candidate.id === projectId);
    if (!project || project.projectIcon) return null;
    return startFetch(host, project);
  };

  const clearEnvironment = (environmentId: string) => {
    const prefix = `${environmentId}:`;
    for (const key of cache.keys()) if (key.startsWith(prefix)) cache.delete(key);
  };

  return { resolve, load, clearEnvironment };
}
