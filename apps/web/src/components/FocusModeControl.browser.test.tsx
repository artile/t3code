import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { isFocusModeActive } from "../lib/focusMode";
import { FocusModeControl } from "./FocusModeControl";

describe("FocusModeControl", () => {
  it("fills the screen and marks focus mode for notifications; leaving fullscreen ends it", async () => {
    await using _screen = await render(<FocusModeControl />);
    expect(isFocusModeActive()).toBe(false);

    await userEvent.keyboard("{ControlOrMeta>}d{/ControlOrMeta}");
    await vi.waitFor(() => expect(isFocusModeActive()).toBe(true));
    await vi.waitFor(() => expect(document.fullscreenElement).toBe(document.documentElement));

    await document.exitFullscreen();
    await vi.waitFor(() => expect(isFocusModeActive()).toBe(false));
  });

  it("Mod+D again leaves focus mode and fullscreen", async () => {
    await using _screen = await render(<FocusModeControl />);

    await userEvent.keyboard("{ControlOrMeta>}d{/ControlOrMeta}");
    await vi.waitFor(() => expect(document.fullscreenElement).toBe(document.documentElement));
    await userEvent.keyboard("{ControlOrMeta>}d{/ControlOrMeta}");
    await vi.waitFor(() => expect(isFocusModeActive()).toBe(false));
    await vi.waitFor(() => expect(document.fullscreenElement).toBeNull());
  });
});
