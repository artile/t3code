import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { CosmosThreadFacts } from "@t3tools/contracts/cosmosConsole";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../../test/render";
import { CosmosShelfTree } from "./SidebarCosmosTab";

const thread = (
  id: string,
  title: string,
  status: "running" | "waiting" | "completed",
  facts: CosmosThreadFacts,
): EnvironmentThreadShell =>
  ({
    environmentId: "env" as EnvironmentId,
    id: id as ThreadId,
    title,
    updatedAt: "2026-12-15T10:00:00.000Z",
    lastVisitedAt: "2026-12-15T10:00:00.000Z",
    latestRun: null,
    source: { status, cosmos: facts },
  }) as unknown as EnvironmentThreadShell;

const at = "2026-12-15T09:00:00.000Z";
const threads = [
  thread("own", "Weekly report", "waiting", {
    role: "coop@myremotely",
    organization: "myremotely",
    project: "myremotely",
    runs: [{ id: "r1", status: "waiting", startedAt: at }],
    waitingFor: "Decision card in HQ",
  }),
  thread("vhr", "Shift plan", "running", {
    role: "coop@vhr",
    organization: "myremotely",
    project: "vhr",
    runs: [{ id: "r2", status: "running", startedAt: at }],
  }),
];

describe("CosmosShelfTree", () => {
  it("folds Organization › Project › Role, names the Client and says what a Run waits for", async () => {
    localStorage.removeItem("t3code:sidebar:cosmos-shelf-folds");
    await using screen = await render(
      <CosmosShelfTree
        threads={threads}
        organizations={[{ id: "myremotely" }]}
        projects={[
          { slug: "myremotely", organization: "myremotely" },
          { slug: "vhr", organization: "myremotely", client: "VHR" },
        ]}
        roles={[
          {
            address: "coop@myremotely",
            organization: "myremotely",
            project: "myremotely",
            supervises: ["coop@vhr"],
          },
          { address: "coop@vhr", organization: "myremotely", project: "vhr" },
        ]}
        routeThreadKey={null}
        onSelect={() => {}}
      />,
    );
    const text = () => screen.container.textContent ?? "";
    for (const label of ["myremotely", "vhr", "· VHR", "coop@vhr", "Weekly report", "Shift plan"]) {
      expect(text()).toContain(label);
    }
    expect(
      screen.container.querySelector('[data-testid="cosmos-waiting-for"]')?.textContent,
    ).toContain("Decision card in HQ");
    await act(() =>
      screen.container
        .querySelector<HTMLButtonElement>('[data-testid="cosmos-fold-myremotely/vhr"]')!
        .click(),
    );
    expect(text()).not.toContain("Shift plan");
    expect(text()).toContain("Weekly report");
    // One Organization: no Organization heading, its Projects stand in the shelf.
    expect(screen.container.querySelector('[data-testid="cosmos-fold-myremotely"]')).toBeNull();
  });

  it("offers to bind the device while HQ does not know its key (COSM-674)", async () => {
    let pressed = 0;
    const tree = (onBindDevice?: () => void) => (
      <CosmosShelfTree
        threads={threads}
        organizations={[{ id: "myremotely" }]}
        projects={[]}
        roles={[]}
        routeThreadKey={null}
        onSelect={() => {}}
        {...(onBindDevice === undefined ? {} : { onBindDevice })}
      />
    );
    await using screen = await render(tree(() => (pressed += 1)));
    const button = screen.container.querySelector<HTMLButtonElement>(
      '[data-testid="cosmos-bind-device"] button',
    );
    expect(button?.textContent).toContain("Bind device");
    await act(() => button!.click());
    expect(pressed).toBe(1);
    await screen.rerender(tree());
    expect(screen.container.querySelector('[data-testid="cosmos-bind-device"]')).toBeNull();
  });
});
