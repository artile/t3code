// oxlint-disable effecttsgo/global-timers -- standalone browser proto entry
import "@fontsource-variable/inter";
import "./splash-proto.css";

import {
  computeSplashBaseSize,
  OPTIMUS_CREST_SPAN_RATIO,
  OPTIMUS_MARK_PATHS,
  SPLASH_BASE_DURATION_MS,
  SPLASH_FLY_IN_DURATION_MS,
} from "./curve.ts";
import {
  createSplashEngine,
  SPLASH_ENGINES,
  type SplashCycleMode,
  type SplashEngineId,
  type SplashEngineInstance,
} from "./engines.ts";
import { createFrameRecorder, type FrameRunMetrics } from "./metrics.ts";

const SPEEDS = [1, 0.5, 0.25] as const;

interface ProtoWindow extends Window {
  __splashProto?: {
    play: (opts?: {
      readonly engine?: SplashEngineId;
      readonly speed?: number;
      readonly coldLoad?: boolean;
      readonly reducedMotion?: boolean;
      readonly holdMs?: number;
      readonly cycleMode?: SplashCycleMode;
    }) => Promise<FrameRunMetrics>;
    renderFrame: (opts: {
      readonly engine?: SplashEngineId;
      readonly phase: "flyin" | "hold" | "exit";
      readonly progressMs?: number;
      readonly progress?: number;
    }) => void;
    cancel: () => void;
    getLastMetrics: () => FrameRunMetrics | null;
    getHistory: () => Record<string, FrameRunMetrics>;
  };
}

function makeBrandSvg(): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 100 100");
  svg.setAttribute("fill", "currentColor");
  svg.setAttribute("aria-hidden", "true");
  for (const item of OPTIMUS_MARK_PATHS) {
    const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
    if (item.evenOdd) p.setAttribute("fill-rule", "evenodd");
    p.setAttribute("d", item.d);
    svg.appendChild(p);
  }
  return svg;
}

/**
 * Simulates realistic Android PWA cold-boot work that fires in prod right when `initialReady` resolves:
 * fixed-iteration JSON/DOM hydration + 64x64 favicon canvas draw (scales realistically with CPU speed).
 */
function simulateColdBootWork(container: HTMLElement): () => void {
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  const runBurst = (iterations: number) => {
    let acc = 0;
    for (let i = 0; i < iterations; i++) {
      acc += Math.sqrt((i % 97) + 1.13);
    }
    const off = document.createElement("canvas");
    off.width = 64;
    off.height = 64;
    const ctx = off.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, 64, 64);
      ctx.fillStyle = "#fff";
      ctx.beginPath();
      ctx.arc(32, 32, 22, 0, Math.PI * 2);
      ctx.fill();
      off.toDataURL("image/png");
    }
    container.dataset.burst = String(Math.round(acc));
  };

  for (const [delay, iterations] of [
    [25, 1_400_000],
    [150, 1_600_000],
    [300, 1_500_000],
  ] as const) {
    timers.push(
      setTimeout(() => {
        runBurst(iterations);
      }, delay),
    );
  }

  return () => {
    for (const handle of timers) clearTimeout(handle);
  };
}

function parseInitialEngine(): SplashEngineId {
  const raw = new URLSearchParams(location.search).get("engine");
  if (raw && SPLASH_ENGINES.some((e) => e.id === raw)) return raw as SplashEngineId;
  return "canvas-2d";
}

function parseInitialCycleMode(): SplashCycleMode {
  const raw = new URLSearchParams(location.search).get("mode");
  if (raw === "exit-only") return "exit-only";
  return "full";
}

function mount() {
  const root = document.getElementById("proto-root");
  if (!root) return;

  const prefersReduced =
    typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

  let activeEngineId: SplashEngineId = parseInitialEngine();
  let cycleMode: SplashCycleMode = parseInitialCycleMode();
  let speed: number = 1;
  let showHud = true;
  let coldLoad = false;
  let reducedMotion = prefersReduced;
  let playing = false;
  let lastMetrics: FrameRunMetrics | null = null;
  const history: Record<string, FrameRunMetrics> = {};
  let pendingResolve: ((metrics: FrameRunMetrics) => void) | null = null;
  let cancelColdWork: (() => void) | null = null;

  const app = document.createElement("div");
  app.className = "sp-app";

  // Realistic mock Optimus Desk screen (tap anywhere to replay)
  const desk = document.createElement("main");
  desk.className = "sp-desk";
  desk.setAttribute("aria-label", "Макет Optimus Desk — тапни будь-де, щоб повторити splash");

  const header = document.createElement("header");
  header.className = "sp-desk-header";

  const brand = document.createElement("div");
  brand.className = "sp-brand";
  const brandMark = document.createElement("span");
  brandMark.className = "sp-brand-mark";
  brandMark.appendChild(makeBrandSvg());
  const brandLabel = document.createElement("span");
  brandLabel.textContent = "Optimus";
  brand.append(brandMark, brandLabel);

  const tabs = document.createElement("div");
  tabs.className = "sp-tabs";
  const tabCards = document.createElement("span");
  tabCards.className = "sp-tab sp-tab-active";
  tabCards.textContent = "Картки";
  const tabBadge = document.createElement("span");
  tabBadge.className = "sp-tab-badge";
  tabBadge.textContent = "3";
  tabCards.appendChild(tabBadge);
  const tabChat = document.createElement("span");
  tabChat.className = "sp-tab";
  tabChat.textContent = "Чат";
  const tabCall = document.createElement("span");
  tabCall.className = "sp-tab";
  tabCall.textContent = "Дзвінок";
  tabs.append(tabCards, tabChat, tabCall);

  header.append(brand, tabs);

  const tapHint = document.createElement("div");
  tapHint.className = "sp-tap-hint";
  const tapText = document.createElement("span");
  const tapStrong = document.createElement("strong");
  tapStrong.textContent = "Тапни будь-де";
  tapText.append(tapStrong, " — повтор запуску (0 fade-out)");
  const tapMode = document.createElement("span");
  tapMode.textContent = "1:1 X";
  tapHint.append(tapText, tapMode);

  const cardList = document.createElement("section");
  cardList.className = "sp-card-list";

  const mockCards = [
    {
      badge: "Блокер",
      badgeClass: "sp-badge-blocker",
      ticket: "COSM-941",
      age: "2 хв",
      title: "1:1 X портал без fade-out — білий герб з прозоростями",
      body: "Іконка летить знизу в центр, зупиняється без стрибка розміру, робить крок назад (0.76×) і вилітає суцільно білою (#FFF) через прозорий ромб.",
      primary: "Затвердити",
      secondary: "Деталі",
    },
    {
      badge: "Рішення",
      badgeClass: "sp-badge-ask",
      ticket: "MR-2184",
      age: "14 хв",
      title: "Увімкнути відкладену гідратацію карток під час splash",
      body: `Пауза фонових iframe і favicon canvas на ${SPLASH_BASE_DURATION_MS} мс прибирає фризи на холодному старті Android Chrome.`,
      primary: "Підтвердити",
      secondary: "Пізніше",
    },
    {
      badge: "Готово",
      badgeClass: "sp-badge-ok",
      ticket: "COSM-926",
      age: "41 хв",
      title: "Cloudflare Worker + Static Assets працюють стабільно",
      body: "Сторінка відкривається через CF Access, Push активний, PAGE_CSP без жодного порушення.",
      primary: "Закрити",
      secondary: "Деталі",
    },
  ];

  for (const item of mockCards) {
    const card = document.createElement("article");
    card.className = "sp-card";

    const top = document.createElement("div");
    top.className = "sp-card-top";
    const badges = document.createElement("div");
    badges.className = "sp-badges";
    const kindBadge = document.createElement("span");
    kindBadge.className = `sp-badge ${item.badgeClass}`;
    kindBadge.textContent = item.badge;
    const ticketBadge = document.createElement("span");
    ticketBadge.className = "sp-badge sp-badge-ticket";
    ticketBadge.textContent = item.ticket;
    badges.append(kindBadge, ticketBadge);
    const age = document.createElement("span");
    age.className = "sp-card-age";
    age.textContent = item.age;
    top.append(badges, age);

    const h2 = document.createElement("h2");
    h2.className = "sp-card-title";
    h2.textContent = item.title;

    const body = document.createElement("p");
    body.className = "sp-card-body";
    body.textContent = item.body;

    const actions = document.createElement("div");
    actions.className = "sp-card-actions";
    const primary = document.createElement("span");
    primary.className = "sp-card-btn sp-card-btn-primary";
    primary.textContent = item.primary;
    const secondary = document.createElement("span");
    secondary.className = "sp-card-btn";
    secondary.textContent = item.secondary;
    actions.append(primary, secondary);

    card.append(top, h2, body, actions);
    cardList.appendChild(card);
  }

  const gateStatus = document.createElement("div");
  gateStatus.className = "sp-hydrated-pill";
  const gateStatusLabel = document.createElement("span");
  gateStatusLabel.textContent = "Калібрування / гідратація";
  const gateStatusValue = document.createElement("strong");
  gateStatusValue.textContent = "Готово";
  gateStatus.append(gateStatusLabel, gateStatusValue);

  desk.append(header, tapHint, cardList, gateStatus);

  // Live FPS / max frame time HUD
  const hud = document.createElement("div");
  hud.className = "sp-hud";
  const hudDot = document.createElement("span");
  hudDot.className = "sp-hud-dot";
  const hudText = document.createElement("span");
  hudText.textContent = "FPS — · max — ms";
  hud.append(hudDot, hudText);

  // Floating control dock
  const dock = document.createElement("section");
  dock.className = "sp-dock";
  dock.setAttribute("aria-label", "Керування тестом splash-анімації");

  // Mode switch: Повний цикл (знизу -> центр -> старт) vs Тільки вихід із центру
  const cycleSeg = document.createElement("div");
  cycleSeg.className = "sp-cycle-seg";
  const fullCycleBtn = document.createElement("button");
  fullCycleBtn.type = "button";
  fullCycleBtn.className = "sp-cycle-btn";
  fullCycleBtn.textContent = "Повний цикл (знизу → центр)";
  fullCycleBtn.addEventListener("click", () => {
    cycleMode = "full";
    syncUi();
    void runReplay();
  });
  const exitOnlyBtn = document.createElement("button");
  exitOnlyBtn.type = "button";
  exitOnlyBtn.className = "sp-cycle-btn";
  exitOnlyBtn.textContent = "Тільки вихід із центру";
  exitOnlyBtn.addEventListener("click", () => {
    cycleMode = "exit-only";
    syncUi();
    void runReplay();
  });
  cycleSeg.append(fullCycleBtn, exitOnlyBtn);

  const topRow = document.createElement("div");
  topRow.className = "sp-dock-row";

  const replayBtn = document.createElement("button");
  replayBtn.type = "button";
  replayBtn.className = "sp-replay-btn";
  replayBtn.textContent = "↻ Replay";

  const speedSeg = document.createElement("div");
  speedSeg.className = "sp-seg";
  const speedButtons = new Map<number, HTMLButtonElement>();
  for (const s of SPEEDS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sp-seg-btn";
    btn.textContent = `${s}×`;
    btn.setAttribute("aria-pressed", String(s === speed));
    btn.addEventListener("click", () => {
      speed = s;
      syncUi();
      void runReplay();
    });
    speedButtons.set(s, btn);
    speedSeg.appendChild(btn);
  }
  topRow.append(replayBtn, speedSeg);

  const enginesGrid = document.createElement("div");
  enginesGrid.className = "sp-engines";
  const engineButtons = new Map<
    SplashEngineId,
    { readonly btn: HTMLButtonElement; readonly meta: HTMLSpanElement }
  >();
  for (const info of SPLASH_ENGINES) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sp-engine-btn";
    if (info.id === "legacy") btn.dataset.legacy = "1";
    btn.setAttribute("aria-pressed", String(info.id === activeEngineId));
    const label = document.createElement("span");
    label.textContent = info.shortLabel;
    const meta = document.createElement("span");
    meta.className = "sp-engine-meta";
    meta.textContent = info.badge;
    btn.append(label, meta);
    btn.addEventListener("click", () => {
      activeEngineId = info.id;
      syncUi();
      void runReplay();
    });
    engineButtons.set(info.id, { btn, meta });
    enginesGrid.appendChild(btn);
  }

  const note = document.createElement("div");
  note.className = "sp-note";

  const toggles = document.createElement("div");
  toggles.className = "sp-toggles";

  const coldBtn = document.createElement("button");
  coldBtn.type = "button";
  coldBtn.className = "sp-chip sp-chip-warn";
  coldBtn.textContent = "Холодний: OFF";
  coldBtn.addEventListener("click", () => {
    coldLoad = !coldLoad;
    syncUi();
    void runReplay();
  });

  const hudBtn = document.createElement("button");
  hudBtn.type = "button";
  hudBtn.className = "sp-chip";
  hudBtn.textContent = "HUD";
  hudBtn.addEventListener("click", () => {
    showHud = !showHud;
    syncUi();
  });

  const themeBtn = document.createElement("button");
  themeBtn.type = "button";
  themeBtn.className = "sp-chip";
  themeBtn.addEventListener("click", () => {
    const nextDark = !document.documentElement.classList.contains("dark");
    document.documentElement.classList.toggle("dark", nextDark);
    syncUi();
  });

  const reducedBtn = document.createElement("button");
  reducedBtn.type = "button";
  reducedBtn.className = "sp-chip";
  reducedBtn.textContent = "Reduced";
  reducedBtn.addEventListener("click", () => {
    reducedMotion = !reducedMotion;
    syncUi();
    void runReplay();
  });

  toggles.append(coldBtn, hudBtn, themeBtn, reducedBtn);
  dock.append(cycleSeg, topRow, enginesGrid, note, toggles);

  const overlayHost = document.createElement("div");
  app.append(desk, hud, dock, overlayHost);
  root.appendChild(app);

  // Instantiate all 4 engines cleanly (kept ready for instant zero-allocation switch)
  const instances = new Map<SplashEngineId, SplashEngineInstance>();
  for (const info of SPLASH_ENGINES) {
    instances.set(info.id, createSplashEngine(info.id, overlayHost));
  }

  const recorder = createFrameRecorder();

  const updateCalibrationLabel = () => {
    const vw = window.innerWidth;
    const base = computeSplashBaseSize(vw);
    const crest = Math.round(base * OPTIMUS_CREST_SPAN_RATIO);
    const pct = ((crest / Math.max(1, vw)) * 100).toFixed(1);
    gateStatusLabel.textContent = `Герб ${crest}px (${pct}vw, X=21.9vw) · 0px стик`;
  };

  const updateHud = (metrics: FrameRunMetrics | null) => {
    hud.hidden = !showHud;
    if (!metrics) {
      hudDot.dataset.tone = "good";
      hudText.textContent = playing ? "Вимір кадрів…" : "FPS — · max — ms";
      return;
    }
    const tone =
      metrics.maxFrameMs <= 20 && metrics.jankFrames === 0
        ? "good"
        : metrics.maxFrameMs <= 34
          ? "warn"
          : "bad";
    hudDot.dataset.tone = tone;
    hudText.textContent =
      `${metrics.avgFps} fps · max ${metrics.maxFrameMs}ms` +
      ` · >20ms: ${metrics.jankFrames}` +
      ` · ${metrics.maxScale}×`;
  };

  const syncUi = () => {
    const activeInfo =
      SPLASH_ENGINES.find((item) => item.id === activeEngineId) ?? SPLASH_ENGINES[0]!;
    note.textContent = activeInfo.summary;

    fullCycleBtn.setAttribute("aria-pressed", String(cycleMode === "full"));
    exitOnlyBtn.setAttribute("aria-pressed", String(cycleMode === "exit-only"));
    tapMode.textContent = cycleMode === "full" ? "Повний цикл" : "З центру";

    for (const [s, btn] of speedButtons) {
      btn.setAttribute("aria-pressed", String(s === speed));
    }
    for (const [id, entry] of engineButtons) {
      entry.btn.setAttribute("aria-pressed", String(id === activeEngineId));
      const rec = history[id];
      entry.meta.textContent = rec
        ? `${rec.maxFrameMs}ms`
        : SPLASH_ENGINES.find((e) => e.id === id)!.badge;
    }

    coldBtn.setAttribute("aria-pressed", String(coldLoad));
    coldBtn.textContent = coldLoad ? "Холодний: ON" : "Холодний: OFF";
    hudBtn.setAttribute("aria-pressed", String(showHud));
    reducedBtn.setAttribute("aria-pressed", String(reducedMotion));
    themeBtn.textContent = document.documentElement.classList.contains("dark") ? "Dark" : "Light";
    dock.dataset.playing = playing ? "1" : "0";
    updateCalibrationLabel();
    updateHud(lastMetrics);
  };

  const cancelAll = () => {
    if (cancelColdWork) {
      cancelColdWork();
      cancelColdWork = null;
    }
    recorder.cancel();
    for (const inst of instances.values()) inst.cancel();
    playing = false;
  };

  const runReplay = (holdMs = 220): Promise<FrameRunMetrics> => {
    cancelAll();

    const engineInfo = SPLASH_ENGINES.find((e) => e.id === activeEngineId)!;
    const engine = instances.get(activeEngineId)!;
    playing = true;
    gateStatusValue.textContent =
      coldLoad && engineInfo.defersHydration
        ? "На паузі до кінця splash"
        : coldLoad
          ? "Йде під час splash"
          : "Спокій";
    syncUi();

    return new Promise<FrameRunMetrics>((resolve) => {
      pendingResolve = resolve;
      engine.play({
        speed,
        reducedMotion,
        holdMs,
        cycleMode,
        onExitStart: ({ maxScale }) => {
          recorder.start({ engineId: activeEngineId, maxScale, coldLoad, speed });
          if (coldLoad && !engineInfo.defersHydration) {
            cancelColdWork = simulateColdBootWork(desk);
          }
        },
        onFinish: () => {
          const metrics = recorder.stop();
          if (cancelColdWork) {
            cancelColdWork();
            cancelColdWork = null;
          }
          if (coldLoad && engineInfo.defersHydration) {
            gateStatusValue.textContent = "Виконано після splash (0 впливу)";
            setTimeout(() => {
              const stop = simulateColdBootWork(desk);
              setTimeout(stop, 320);
            }, 0);
          } else {
            gateStatusValue.textContent = "Готово";
          }
          playing = false;
          lastMetrics = metrics;
          history[activeEngineId] = metrics;
          syncUi();
          const done = pendingResolve;
          pendingResolve = null;
          done?.(metrics);
        },
      });
    });
  };

  replayBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    void runReplay();
  });

  desk.addEventListener("click", () => {
    void runReplay();
  });

  window.addEventListener("keydown", (event) => {
    if (event.code === "Space" || event.key === "r" || event.key === "R") {
      event.preventDefault();
      void runReplay();
    }
  });

  window.addEventListener("resize", updateCalibrationLabel);

  // Expose deterministic test & frame-seek hook for Playwright benchmarking and visual verification.
  (window as ProtoWindow).__splashProto = {
    play: (opts = {}) => {
      if (opts.engine) activeEngineId = opts.engine;
      if (opts.speed !== undefined) speed = opts.speed;
      if (opts.coldLoad !== undefined) coldLoad = opts.coldLoad;
      if (opts.reducedMotion !== undefined) reducedMotion = opts.reducedMotion;
      if (opts.cycleMode) cycleMode = opts.cycleMode;
      syncUi();
      return runReplay(opts.holdMs ?? 120);
    },
    renderFrame: (opts) => {
      cancelAll();
      if (opts.engine) activeEngineId = opts.engine;
      const engine = instances.get(activeEngineId)!;
      const baseDur = opts.phase === "flyin" ? SPLASH_FLY_IN_DURATION_MS : SPLASH_BASE_DURATION_MS;
      const progress =
        opts.progress !== undefined
          ? opts.progress
          : Math.min(1, Math.max(0, (opts.progressMs ?? 0) / baseDur));
      playing = true;
      showHud = false;
      syncUi();
      engine.renderAt?.({ phase: opts.phase, progress });
    },
    cancel: () => {
      cancelAll();
      syncUi();
    },
    getLastMetrics: () => lastMetrics,
    getHistory: () => ({ ...history }),
  };

  syncUi();
  if (new URLSearchParams(location.search).get("autoplay") !== "0") {
    void runReplay(220);
  }
}

mount();
