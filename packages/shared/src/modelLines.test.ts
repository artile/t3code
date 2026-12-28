import { expect, it } from "vite-plus/test";

import { modelLine, modelLineName, modelsOfLine } from "./modelLines.ts";

it("puts every version of a model in one line", () => {
  expect(
    [
      "claude-opus-5-6",
      "gpt-6.3-astra",
      "proxy/deepseek-v4p1-flash-1214",
      "proxy/deepseek-v4p1-flash-1214-ultrafast",
      "opencode/deepseek-v4.1-flash-free",
      "gemini-4-neon",
      "gemini-helium",
      "gemini-pro-orchestrator-neon",
    ].map(modelLine),
  ).toEqual([
    "claude-opus",
    "gpt-astra",
    "deepseek-flash",
    "deepseek-flash-ultrafast",
    "deepseek-flash-free",
    "gemini",
    "gemini",
    "gemini-pro-orchestrator-neon",
  ]);
  expect(["claude-opus", "gpt-astra", "deepseek-flash"].map(modelLineName)).toEqual([
    "Claude Opus",
    "GPT Astra",
    "DeepSeek Flash",
  ]);
});

it("orders a line by version, newest first", () => {
  expect(
    modelsOfLine(
      [
        "claude-opus-4-8",
        "claude-opus-5-6",
        "claude-sonnet-5-6",
        "claude-opus-5",
        "claude-opus-5-10",
      ],
      "claude-opus",
    ),
  ).toEqual(["claude-opus-5-10", "claude-opus-5-6", "claude-opus-5", "claude-opus-4-8"]);
  expect(
    modelsOfLine(
      ["proxy/deepseek-v4-flash", "proxy/deepseek-v4p1-flash-1214"],
      "deepseek-flash",
    )[0],
  ).toBe("proxy/deepseek-v4p1-flash-1214");
});
