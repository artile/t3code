import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { AssistantSelectionToolbar } from "./AssistantSelectionToolbar";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };

function Timeline({ onCite }: { onCite: (citation: AssistantCitation) => boolean }) {
  const [viewport, setViewport] = useState<HTMLElement | null>(null);
  return (
    <div ref={setViewport} className="h-80 w-[640px] overflow-y-auto p-6 text-sm">
      <AssistantSelectionToolbar
        viewport={viewport}
        isWorking={false}
        threadRef={threadRef}
        onCite={onCite}
      />
      <div data-assistant-citation-source="message-1">
        <p>
          The migration gate runs first, and the <span>keepers</span> decide which rows survive the
          rewrite before the old table is dropped.
        </p>
      </div>
    </div>
  );
}

describe("AssistantSelectionToolbar", () => {
  it("offers a retry outside the selection when the composer cannot accept the quote", async () => {
    const onCite = vi.fn((_citation: AssistantCitation) => false);
    await using screen = await render(<Timeline onCite={onCite} />);
    const word = screen.getByText("keepers");
    const { width, height } = word.element().getBoundingClientRect();
    const released = { x: width / 2, y: height / 2 };

    await userEvent.dblClick(word, { position: released });
    await expect
      .element(page.getByRole("button", { name: "Cite selection in composer" }))
      .toBeVisible();

    // force: Playwright otherwise waits for whatever covers the point to move away.
    await userEvent.click(word, {
      position: { x: released.x + 5, y: released.y + 5 },
      force: true,
    });
    expect(onCite.mock.calls.map(([citation]) => citation.text)).toEqual(["keepers"]);
  });
});
