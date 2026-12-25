import { DEFAULT_COSMOS_VIEW_SETTINGS } from "@t3tools/contracts/cosmosConsole";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../../test/render";
import { CosmosViewMenu } from "./SidebarCosmosViewMenu";

describe("CosmosViewMenu", () => {
  it("opens with the Organizations, Projects and grouping of the console", async () => {
    const picked: unknown[] = [];
    await using screen = await render(
      <CosmosViewMenu
        organizations={[{ id: "cosmos" }, { id: "citata" }]}
        projects={[{ slug: "fridman", organization: "citata" }]}
        view={DEFAULT_COSMOS_VIEW_SETTINGS}
        onChange={(next) => picked.push(next)}
        onCopySparkPublicKey={() => {}}
      />,
    );
    await act(() =>
      screen.container
        .querySelector<HTMLButtonElement>('[data-testid="sidebar-cosmos-view-menu"]')!
        .click(),
    );
    const menu = document.body.textContent ?? "";
    for (const label of ["Show", "All", "cosmos", "citata", "fridman", "Group", "No grouping"]) {
      expect(menu).toContain(label);
    }
    const citata = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
      (item) => item.textContent === "citata",
    )!;
    await act(() => citata.click());
    expect(picked).toEqual([{ filter: { kind: "organization", id: "citata" }, grouping: "none" }]);
  });
});
