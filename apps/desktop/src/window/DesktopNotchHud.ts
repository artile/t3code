import type { DesktopNotchHudCounts } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Electron from "electron";

import * as IpcChannels from "../ipc/channels.ts";
import * as DesktopWindow from "./DesktopWindow.ts";

export const NOTCH_HUD_WIDTH = 176;
export const NOTCH_HUD_HEIGHT = 36;
const NOTCH_OPEN_URL = "t3-notch://open";

const FORK_SVG =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#7dd3fc" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21v-7"/><path d="M12 14l-6-6"/><path d="M12 14l6-6"/><path d="M6 12V8h4"/><path d="M18 12V8h-4"/></svg>';
const NOTE_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#cbd5e1" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>';

export function notchHudBounds(displayBounds: Electron.Rectangle): Electron.Rectangle {
  return {
    x: Math.round(displayBounds.x + (displayBounds.width - NOTCH_HUD_WIDTH) / 2),
    y: displayBounds.y,
    width: NOTCH_HUD_WIDTH,
    height: NOTCH_HUD_HEIGHT,
  };
}

export function notchHudInnerMarkup(counts: DesktopNotchHudCounts): string {
  const decisions = Math.max(0, Math.floor(counts.decisions));
  const notes = Math.max(0, Math.floor(counts.notes));
  if (decisions === 0 && notes === 0) return "";
  const parts: string[] = [];
  if (decisions > 0) {
    parts.push(`<span class="m">${FORK_SVG}<span>${decisions}</span></span>`);
  }
  if (decisions > 0 && notes > 0) {
    parts.push('<span class="sep"></span>');
  }
  if (notes > 0) {
    parts.push(`<span class="m"><span>${notes}</span>${NOTE_SVG}</span>`);
  }
  return parts.join("");
}

function notchHudShellHtml(): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: transparent;
    display: flex;
    align-items: flex-start;
    justify-content: center;
    user-select: none;
    -webkit-user-select: none;
  }
  #pill {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    padding: 7px 18px 9px;
    min-width: 120px;
    background: #000000;
    color: #ffffff;
    border: none;
    border-radius: 0 0 16px 16px;
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(255, 255, 255, 0.08);
    cursor: pointer;
    font: 600 14px/1 -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
    font-variant-numeric: tabular-nums;
    outline: none;
  }
  #pill:hover {
    box-shadow: 0 8px 22px rgba(0, 0, 0, 0.6), 0 0 0 1px rgba(125, 211, 252, 0.42);
  }
  .m {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .sep {
    width: 1px;
    height: 13px;
    background: rgba(255, 255, 255, 0.24);
  }
</style>
</head>
<body>
  <button id="pill" type="button" aria-label="Open T3 Decisions"></button>
  <script>
    document.getElementById("pill").addEventListener("click", () => {
      window.location.href = ${JSON.stringify(NOTCH_OPEN_URL)};
    });
  </script>
</body>
</html>`;
}

export interface DesktopNotchHudShape {
  readonly updateCounts: (counts: DesktopNotchHudCounts) => Effect.Effect<void>;
}

export class DesktopNotchHud extends Context.Service<DesktopNotchHud, DesktopNotchHudShape>()(
  "@t3tools/desktop/window/DesktopNotchHud",
) {}

export const layer: Layer.Layer<DesktopNotchHud, never, DesktopWindow.DesktopWindow> = Layer.effect(
  DesktopNotchHud,
  Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    const desktopWindow = yield* DesktopWindow.DesktopWindow;
    const runFork = Effect.runForkWith(yield* Effect.context<never>());

    let hudWindow: Electron.BrowserWindow | null = null;
    let ready = false;
    let latestCounts: DesktopNotchHudCounts = { decisions: 0, notes: 0 };

    const positionWindow = (win: Electron.BrowserWindow) => {
      if (win.isDestroyed()) return;
      const display = Electron.screen.getPrimaryDisplay();
      win.setBounds(notchHudBounds(display.bounds), false);
    };

    const syncWindowContents = (win: Electron.BrowserWindow, counts: DesktopNotchHudCounts) => {
      if (win.isDestroyed()) return;
      const markup = notchHudInnerMarkup(counts);
      if (markup.length === 0) {
        if (win.isVisible()) win.hide();
        return;
      }
      if (!ready) return;
      void win.webContents
        .executeJavaScript(
          `(() => { const p = document.getElementById("pill"); if (p) p.innerHTML = ${JSON.stringify(markup)}; })()`,
        )
        .catch(() => undefined);
      positionWindow(win);
      if (!win.isVisible()) {
        win.showInactive();
      }
    };

    const handleNotchClick = () => {
      runFork(
        Effect.gen(function* () {
          if (platform === "darwin") {
            Electron.app.focus({ steal: true });
          }
          const mainWin = yield* desktopWindow.revealOrCreateMain.pipe(Effect.option);
          if (Option.isSome(mainWin) && !mainWin.value.isDestroyed()) {
            mainWin.value.webContents.send(IpcChannels.OPEN_DECISION_OVERLAY_CHANNEL);
          }
        }),
      );
    };

    const ensureHudWindow = (): Electron.BrowserWindow => {
      if (hudWindow !== null && !hudWindow.isDestroyed()) return hudWindow;
      ready = false;
      const bounds = notchHudBounds(Electron.screen.getPrimaryDisplay().bounds);
      const win = new Electron.BrowserWindow({
        ...bounds,
        alwaysOnTop: true,
        backgroundColor: "#00000000",
        closable: false,
        focusable: false,
        frame: false,
        fullscreenable: false,
        hasShadow: false,
        maximizable: false,
        minimizable: false,
        movable: false,
        resizable: false,
        show: false,
        skipTaskbar: true,
        title: "T3 Code Notch HUD",
        transparent: true,
        ...(platform === "darwin" ? { type: "panel" as const } : {}),
        webPreferences: {
          backgroundThrottling: false,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      win.setAlwaysOnTop(true, "screen-saver");
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      win.webContents.on("will-navigate", (event, url) => {
        event.preventDefault();
        if (url === NOTCH_OPEN_URL) handleNotchClick();
      });
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      win.webContents.once("did-finish-load", () => {
        ready = true;
        syncWindowContents(win, latestCounts);
      });
      win.on("closed", () => {
        if (hudWindow === win) {
          hudWindow = null;
          ready = false;
        }
      });
      void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(notchHudShellHtml())}`);
      hudWindow = win;
      return win;
    };

    const reposition = () => {
      if (hudWindow !== null && !hudWindow.isDestroyed() && hudWindow.isVisible()) {
        positionWindow(hudWindow);
      }
    };

    if (platform === "darwin" && Electron.screen !== undefined) {
      Electron.screen.on("display-metrics-changed", reposition);
      Electron.screen.on("display-added", reposition);
      Electron.screen.on("display-removed", reposition);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          Electron.screen.removeListener("display-metrics-changed", reposition);
          Electron.screen.removeListener("display-added", reposition);
          Electron.screen.removeListener("display-removed", reposition);
          if (hudWindow !== null && !hudWindow.isDestroyed()) {
            hudWindow.destroy();
          }
          hudWindow = null;
        }),
      );
    }

    return {
      updateCounts: Effect.fn("desktop.notchHud.updateCounts")(function* (
        counts: DesktopNotchHudCounts,
      ) {
        yield* Effect.sync(() => {
          latestCounts = counts;
          if (platform !== "darwin") return;
          const hasPending = counts.decisions > 0 || counts.notes > 0;
          if (!hasPending) {
            if (hudWindow !== null && !hudWindow.isDestroyed() && hudWindow.isVisible()) {
              hudWindow.hide();
            }
            return;
          }
          const win = ensureHudWindow();
          syncWindowContents(win, counts);
        });
      }),
    } satisfies DesktopNotchHudShape;
  }),
);
