import type { NamedPage } from "@t3tools/shared/cardSignature";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";

import type { ThreadStructureVisibleTurnItem } from "./state/shell.ts";

/** The pages of a thread's timeline with the names of their cards. */
export const shownCards = (rows: ReadonlyArray<ThreadStructureVisibleTurnItem>): NamedPage[] =>
  rows.flatMap(({ item }) => {
    const page = item.type === "dynamic_tool" ? htmlRenderFromToolItem(item) : undefined;
    return page === undefined
      ? []
      : [
          {
            id: page.attachmentId,
            name: page.card?.name,
            ...(item.runId === null ? { serverDrawn: true } : {}),
          },
        ];
  });
