import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({ openIssue: vi.fn() }));
const environmentId = EnvironmentId.make("env");

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../components/issue/issueListPreferences", () => ({
  readIssueListPreferences: () => ({}),
}));
vi.mock("../rightPanelStore", () => ({
  ISSUES_PANEL_REF: { environmentId: "issues", threadId: "issues" },
  PULL_REQUESTS_PANEL_REF: { environmentId: "pulls", threadId: "pulls" },
  useRightPanelStore: { getState: () => ({ openIssue: state.openIssue }) },
}));
vi.mock("../rpc/atomRegistry", () => ({
  appAtomRegistry: {
    get: () => new Map([[environmentId, { environment: { capabilities: { issues: true } } }]]),
  },
}));
vi.mock("../state/server", () => ({
  environmentServerConfigsAtom: {},
}));
vi.mock("../state/entities", () => ({
  readProjects: () => [
    {
      id: ProjectId.make("project"),
      environmentId,
      repositoryIdentity: {
        canonicalKey: "github.com/owner/repo",
        provider: SourceControlProviderKind.make("github"),
        displayName: "owner/repo",
        owner: "owner",
        name: "repo",
      },
    },
  ],
}));

const { useOpenIssueLink } = await import("./openIssueLink");

const url = "https://github.com/owner/repo/issues/1";
const threadRef = { environmentId, threadId: ThreadId.make("thread") };

function setup() {
  state.openIssue.mockReset();
}

function click(modifiers: { altKey?: boolean; shiftKey?: boolean; button?: number } = {}) {
  return {
    metaKey: false,
    ctrlKey: false,
    ...modifiers,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
}

describe("useOpenIssueLink", () => {
  it.each([
    ["GitHub issue", url],
    ["Linear issue", "https://linear.app/team/issue/ENG-42"],
    ["Todoer issue", "https://todoer.myremo.ai/COSM-123"],
    ["Jira issue", "https://acme.atlassian.net/browse/PROJ-9"],
  ])(
    "does not hijack normal or middle clicks on a %s into the in-app Issues panel",
    (_label, issueUrl) => {
      setup();
      const normalClick = click();
      expect(useOpenIssueLink(threadRef)(normalClick, issueUrl)).toBe(false);
      expect(normalClick.preventDefault).not.toHaveBeenCalled();

      const middleClick = click({ button: 1 });
      expect(useOpenIssueLink(threadRef)(middleClick, issueUrl)).toBe(false);
      expect(middleClick.preventDefault).not.toHaveBeenCalled();

      expect(state.openIssue).not.toHaveBeenCalled();
    },
  );
});
