/// <reference types="node" />
// oxlint-disable effecttsgo/node-builtin-import -- standalone node:test suite outside Effect runtime
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  computePortalTarget,
  computeSplashBaseSize,
  foreheadDiamondBounds,
  OPTIMUS_CREST_SPAN_RATIO,
  OPTIMUS_MARK_PATHS,
  OPTIMUS_SILHOUETTE_PATH,
  sampleFlyIn,
  sampleFocalY,
  sampleMarkOpacity,
  sampleScrimOpacity,
  sampleSmoothScale,
  sampleSmoothTimeline,
  SPLASH_BASE_DURATION_MS,
  SPLASH_FLY_IN_DURATION_MS,
  X_SPLASH_CREST_VW_RATIO,
} from "./curve.ts";

NodeTest.describe("optimus-desk isolated splash proto curve (1:1 X zero-fade-out)", () => {
  NodeTest.it(
    "keeps smooth C-infinity pre-dip 1.00 -> ~0.75 and strictly monotonic accelerating zoom",
    () => {
      const target = computePortalTarget(390, 844);
      const finalScale = target.clearanceScale;

      NodeAssert.equal(sampleSmoothScale(0, finalScale), 1);
      NodeAssert.ok(Math.abs(sampleSmoothScale(1, finalScale) - finalScale) < 1e-6);

      // Find exact minimum of the pre-dip.
      let minScale = Infinity;
      let minT = 0;
      const N = 400;
      for (let i = 0; i <= N; i++) {
        const t = i / N;
        const s = sampleSmoothScale(t, finalScale);
        if (s < minScale) {
          minScale = s;
          minT = t;
        }
      }
      NodeAssert.ok(minT > 0.42 && minT < 0.56, `pre-dip trough at unexpected t=${minT}`);
      NodeAssert.ok(
        minScale >= 0.72 && minScale <= 0.78,
        `pre-dip trough scale=${minScale.toFixed(4)} outside X range [0.72, 0.78]`,
      );

      // Strictly monotonic positive velocity after trough (zero sawtooth deceleration kinks).
      const dt = 1 / 200;
      let prevVel = 0;
      let prevScale = sampleSmoothScale(minT + dt, finalScale);
      for (let t = minT + 2 * dt; t <= 1; t += dt) {
        const cur = sampleSmoothScale(t, finalScale);
        const vel = (cur - prevScale) / dt;
        NodeAssert.ok(cur > prevScale, `zoom should increase at t=${t.toFixed(3)}`);
        NodeAssert.ok(
          vel >= prevVel - 1e-6,
          `zoom velocity dropped at t=${t.toFixed(3)}: ${vel.toFixed(3)} < ${prevVel.toFixed(3)}`,
        );
        prevScale = cur;
        prevVel = vel;
      }
    },
  );

  NodeTest.it(
    "guarantees ZERO fade-out (markOpacity === 1.0 everywhere) and full physical corner clearance",
    () => {
      for (let i = 0; i <= 100; i++) {
        const t = i / 100;
        NodeAssert.equal(sampleMarkOpacity(t), 1, `markOpacity must stay 1.0 at t=${t}`);
      }

      for (const [vw, vh] of [
        [390, 844],
        [412, 915],
        [768, 1024],
        [1440, 900],
      ] as const) {
        const base = computeSplashBaseSize(vw);
        const target = computePortalTarget(vw, vh, base);
        const unit = (base * target.clearanceScale) / 100;

        // Viewport corners mapped back into 0..100 SVG coordinates at t = 1.
        const halfSvgW = (vw * 0.5) / unit;
        const halfSvgH = (vh * 0.5) / unit;
        const { yTop, yBot } = foreheadDiamondBounds(halfSvgW);

        NodeAssert.ok(
          halfSvgW < 11,
          `corner x outside forehead diamond for ${vw}x${vh}: halfSvgW=${halfSvgW}`,
        );
        NodeAssert.ok(
          target.focalY - halfSvgH > yTop,
          `top corners not cleared for ${vw}x${vh}: ${target.focalY - halfSvgH} <= ${yTop}`,
        );
        NodeAssert.ok(
          target.focalY + halfSvgH < yBot,
          `bottom corners not cleared for ${vw}x${vh}: ${target.focalY + halfSvgH} >= ${yBot}`,
        );
      }
    },
  );

  NodeTest.it(
    "arrives from Phase 1 bottom-dock fly-in at exact center and scale 1.0000 with zero jump",
    () => {
      const vw = 390;
      const vh = 844;
      const base = computeSplashBaseSize(vw);

      // Visible crest matches X's 21.88vw measurement within 1px on mobile.
      const visibleCrest = base * OPTIMUS_CREST_SPAN_RATIO;
      const expectedXCrest = vw * X_SPLASH_CREST_VW_RATIO;
      NodeAssert.ok(
        Math.abs(visibleCrest - expectedXCrest) < 1.0,
        `crest ${visibleCrest.toFixed(2)}px vs X ${expectedXCrest.toFixed(2)}px`,
      );

      const start = sampleFlyIn(0, vw, vh, base);
      NodeAssert.ok(start.cy > vh * 0.75, "fly-in must start near bottom dock");
      NodeAssert.ok(start.scale < 0.7, "dock icon must start smaller than splash icon");

      const end = sampleFlyIn(1, vw, vh, base);
      NodeAssert.equal(end.cx, vw * 0.5);
      NodeAssert.equal(end.cy, vh * 0.5);
      NodeAssert.equal(end.scale, 1);
      NodeAssert.equal(end.winLeft, 0);
      NodeAssert.equal(end.winTop, 0);
      NodeAssert.equal(end.winWidth, vw);
      NodeAssert.equal(end.winHeight, vh);
      NodeAssert.equal(end.winRadius, 0);

      // Exact continuity into Phase 2 exit t = 0.
      const exit0 = sampleSmoothScale(0, 130);
      NodeAssert.equal(exit0, end.scale);
      NodeAssert.equal(sampleFocalY(0, 16.59), 50);
      NodeAssert.equal(sampleFocalY(0.48, 16.59), 50);
      NodeAssert.equal(sampleFocalY(0.86, 16.59), 16.59);
    },
  );

  NodeTest.it("keeps scrim fade bounded and generates dense WAAPI timelines", () => {
    NodeAssert.equal(SPLASH_BASE_DURATION_MS, 160);
    NodeAssert.equal(SPLASH_FLY_IN_DURATION_MS, 460);
    NodeAssert.equal(sampleScrimOpacity(0), 1);
    NodeAssert.equal(sampleScrimOpacity(0.54), 1);
    NodeAssert.equal(sampleScrimOpacity(1), 0);

    const timeline = sampleSmoothTimeline(130, 64, 16.59);
    NodeAssert.equal(timeline.length, 65);
    NodeAssert.equal(timeline[0]!.t, 0);
    NodeAssert.equal(timeline.at(-1)!.t, 1);
    NodeAssert.ok(timeline.every((s) => s.markOpacity === 1));
    NodeAssert.ok(OPTIMUS_SILHOUETTE_PATH.startsWith("M6 8"));
    NodeAssert.equal(OPTIMUS_MARK_PATHS.length, 8);
  });

  NodeTest.it("proto/splash/index.html has zero inline scripts for PAGE_CSP compliance", () => {
    const html = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "index.html"), "utf8");
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    NodeAssert.ok(scripts.length >= 2);
    for (const [, attrs, body] of scripts) {
      NodeAssert.match(attrs ?? "", /\bsrc="/);
      NodeAssert.equal((body ?? "").trim(), "");
    }
  });
});
