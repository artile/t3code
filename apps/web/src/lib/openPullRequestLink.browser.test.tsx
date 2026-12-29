import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";

const state = vi.hoisted(() => ({
  preview: vi.fn(),
  openLink: vi.fn(),
  projects: undefined as ReadonlyArray<unknown> | undefined,
  threadShells: undefined as
    | Readonly<Record<string, { projectId: string; worktreePath: string | null }>>
    | undefined,
}));
vi.mock("../state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => state.preview }));
vi.mock("../browser/useOpenLink", () => ({ useOpenLink: () => state.openLink }));
vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: () => EnvironmentId.make("local"),
}));
vi.mock("../state/entities", async (original) => ({
  ...(await original<typeof import("../state/entities")>()),
  readProjects: () => state.projects ?? [project],
  useProjects: () => [project],
  readProject: () => project,
  readThreadShell: (ref: ScopedThreadRef) =>
    state.threadShells?.[scopedThreadKey(ref)] ?? { projectId: "project", worktreePath: null },
}));
vi.mock("../state/server", async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original<typeof import("../state/server")>()),
    environmentServerConfigsAtom: Atom.make(new Map([["local", {}]])),
  };
});

import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { __setClientSettingsForTests } from "../hooks/useSettings";
import { AppAtomRegistryProvider } from "../rpc/atomRegistry";
import { useRightPanelStore } from "../rightPanelStore";
import { useDiffPanelStore } from "../diffPanelStore";
import { useOpenChangeRequestLink, useOpenPrLink } from "./openPullRequestLink";

const environmentId = EnvironmentId.make("local");
const threadRef = scopeThreadRef(environmentId, ThreadId.make("thread"));
const project = {
  id: "project",
  environmentId,
  workspaceRoot: "/repo",
  repositoryIdentity: {
    provider: "github",
    canonicalKey: "github.com/effect-ts/effect",
    displayName: "Effect-TS/effect",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "https://github.com/Effect-TS/effect.git",
    },
  },
};
const commitUrl = `https://github.com/Effect-TS/effect/commit/${"a".repeat(40)}?plain=1#diff-original`;
const pullRequestUrl = "https://github.com/Effect-TS/effect/pull/86";

function CommitLink({
  url = commitUrl,
  targetRef = threadRef,
}: {
  url?: string;
  targetRef?: ScopedThreadRef;
}) {
  const open = useOpenChangeRequestLink(targetRef);
  return (
    <a
      href={url}
      onClick={(event) => {
        if (!open(event, url)) event.preventDefault();
      }}
      onAuxClick={(event) => {
        if (event.button === 1 && !open(event, url)) event.preventDefault();
      }}
    >
      Commit
    </a>
  );
}

function ThreadPullRequestButton() {
  const openPr = useOpenPrLink(threadRef);
  return (
    <button
      type="button"
      onClick={(event) => openPr(event, pullRequestUrl)}
      onAuxClick={(event) => openPr(event, pullRequestUrl)}
    >
      Pull request
    </button>
  );
}

function setup() {
  state.projects = undefined;
  state.threadShells = undefined;
  state.preview.mockReset().mockResolvedValue(AsyncResult.success({ sources: [] }));
  state.openLink.mockReset().mockResolvedValue(undefined);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    pullRequestLinksOpenInApp: true,
    browserLinkTarget: "app",
  });
  useDiffPanelStore.setState({
    byThreadKey: {},
    branchBaseRefByThreadKey: {},
  });
  useRightPanelStore.setState({ byThreadKey: {}, userActionRevisionByThreadKey: {} });
}

it("does not hijack GitHub commit clicks into the in-app Diff pane on normal or middle click", async () => {
  setup();
  const sha = "a".repeat(40);
  state.preview.mockResolvedValue(
    AsyncResult.success({ sources: [{ kind: "commit", headRef: sha }] }),
  );
  await using screen = await render(
    <AppAtomRegistryProvider>
      <CommitLink />
    </AppAtomRegistryProvider>,
  );
  const link = screen.getByRole("link", { name: "Commit" });
  await link.click();
  await link.click({ button: "middle" });
  expect(state.preview).not.toHaveBeenCalled();
  expect(useDiffPanelStore.getState().byThreadKey).toEqual({});
  expect(useRightPanelStore.getState().byThreadKey).toEqual({});
});

it("opens a GitHub pull request externally via openLink on both normal and middle click", async () => {
  setup();
  await using screen = await render(
    <AppAtomRegistryProvider>
      <ThreadPullRequestButton />
    </AppAtomRegistryProvider>,
  );
  const button = screen.getByRole("button", { name: "Pull request" });
  await button.click();
  await vi.waitFor(() =>
    expect(state.openLink).toHaveBeenCalledWith(pullRequestUrl, expect.objectContaining({})),
  );
  state.openLink.mockClear();

  await button.click({ button: "middle" });
  await vi.waitFor(() =>
    expect(state.openLink).toHaveBeenCalledWith(
      pullRequestUrl,
      expect.objectContaining({ event: expect.objectContaining({ button: 1 }) }),
    ),
  );
  expect(useRightPanelStore.getState().byThreadKey).toEqual({});
});
