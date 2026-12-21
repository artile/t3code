import { memo, useRef } from "react";
import { describe, expect, it } from "vite-plus/test";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { act, render } from "../../../test/render";
import {
  THREAD_CONTEXT_DROP_EVENT,
  THREAD_CONTEXT_HOVER_EVENT,
  dropThreadContext,
  endThreadContextDrag,
  findDropTarget,
  moveThreadContextDrag,
  useThreadContextDrop,
} from "./threadContextDrag";
import type { ThreadContextDropRef } from "./threadContextDrop.logic";

const ENVIRONMENT_ID = "environment-local" as EnvironmentId;

// ChatComposer is memoized and reused across thread navigation; each render's
// drop callback must write into the draft of the thread it last rendered.
const ComposerDropTarget = memo(function ComposerDropTarget({
  draftKey,
  drafts,
}: {
  draftKey: string;
  drafts: Map<string, Array<ThreadId>>;
}) {
  const targetRef = useRef<HTMLDivElement | null>(null);
  useThreadContextDrop(targetRef, ENVIRONMENT_ID, draftKey, (refs, isActive) => {
    if (!isActive()) return;
    drafts.get(draftKey)?.push(...refs.map((ref) => ref.threadId));
  });
  return <div data-drop-target ref={targetRef} />;
});

describe("useThreadContextDrop", () => {
  it("drops into the last rendered thread's draft when the memoized target is reused", async () => {
    const drafts = new Map<string, Array<ThreadId>>([
      ["thread-a", []],
      ["thread-b", []],
    ]);

    await using screen = await render(<ComposerDropTarget draftKey="thread-a" drafts={drafts} />);
    await screen.rerender(<ComposerDropTarget draftKey="thread-b" drafts={drafts} />);

    const dropped: ScopedThreadRef = {
      environmentId: ENVIRONMENT_ID,
      threadId: "thread-dropped" as ThreadId,
    };
    const target = screen.container.querySelector("[data-drop-target]");
    expect(target).not.toBeNull();
    await act(() => {
      target!.dispatchEvent(new CustomEvent(THREAD_CONTEXT_DROP_EVENT, { detail: [dropped] }));
    });

    expect(drafts.get("thread-b")).toEqual(["thread-dropped"]);
    expect(drafts.get("thread-a")).toEqual([]);
  });
});

describe("dropThreadContext", () => {
  it("sends a drop anywhere in the chat pane to that pane's composer", async () => {
    await using screen = await render(
      <div>
        <div data-testid="outside" style={{ height: 40 }} />
        <div data-chat-workspace-drop-target="true">
          <div data-testid="timeline" style={{ height: 200 }} />
          <form data-thread-context-drop="true" style={{ height: 40 }} />
        </div>
      </div>,
    );
    const pointOf = (testId: string) => {
      const rect = screen.container
        .querySelector(`[data-testid="${testId}"]`)!
        .getBoundingClientRect();
      return { x: rect.left + 5, y: rect.top + 5 };
    };
    const composer = screen.container.querySelector("form")!;
    const received: Array<ReadonlyArray<ThreadContextDropRef>> = [];
    composer.addEventListener(THREAD_CONTEXT_DROP_EVENT, (event) =>
      received.push((event as CustomEvent<ReadonlyArray<ThreadContextDropRef>>).detail),
    );
    const dropped: ThreadContextDropRef = {
      environmentId: ENVIRONMENT_ID,
      threadId: "thread-dropped" as ThreadId,
    };

    expect(findDropTarget(pointOf("timeline"))).toBe(composer);
    expect(dropThreadContext(pointOf("timeline"), [dropped])).toBe(true);
    expect(received).toEqual([[dropped]]);
    expect(findDropTarget(pointOf("outside"))).toBeNull();
    expect(dropThreadContext(pointOf("outside"), [dropped])).toBe(false);
  });

  it("tells the composer once when a drag reaches the chat pane, so it can load early", async () => {
    await using screen = await render(
      <div data-chat-workspace-drop-target="true">
        <div data-testid="timeline" style={{ height: 200 }} />
        <form data-thread-context-drop="true" style={{ height: 40 }} />
      </div>,
    );
    const rect = screen.container
      .querySelector('[data-testid="timeline"]')!
      .getBoundingClientRect();
    const composer = screen.container.querySelector("form")!;
    const hovered: Array<ReadonlyArray<ThreadContextDropRef>> = [];
    composer.addEventListener(THREAD_CONTEXT_HOVER_EVENT, (event) =>
      hovered.push((event as CustomEvent<ReadonlyArray<ThreadContextDropRef>>).detail),
    );
    const dragged: ThreadContextDropRef = {
      environmentId: ENVIRONMENT_ID,
      threadId: "thread-dragged" as ThreadId,
    };
    const label = { title: "Dragged", count: 1 };

    moveThreadContextDrag({ x: rect.left + 5, y: rect.top + 5 }, label, () => [dragged]);
    moveThreadContextDrag({ x: rect.left + 9, y: rect.top + 9 }, label, () => [dragged]);
    endThreadContextDrag();

    expect(hovered).toEqual([[dragged]]);
    expect(composer.hasAttribute("data-thread-context-over")).toBe(false);
  });
});
