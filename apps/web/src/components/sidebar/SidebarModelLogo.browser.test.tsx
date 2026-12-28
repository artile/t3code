import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { SidebarModelLogo } from "./SidebarModelLogo";

const options = { router: false } as const;

it.each([
  ["claude-opus-5-5", "Opus 5.5", "anthropic"],
  ["gpt-6-luna", "GPT-6 Luna", "openai"],
  ["gemini-3-pro", "Gemini 3 Pro", "google"],
  ["deepseek-v4p1-flash-1214", "DS V4.1 Flash 1214", "deepseek"],
])("shows the %s maker's logo", async (slug, label, vendor) => {
  await using screen = await render(
    <SidebarModelLogo
      modelSlug={slug}
      modelLabel={label}
      fallback={<i data-testid="provider" />}
    />,
    options,
  );
  const logo = screen.container.querySelector("[data-model-vendor]");
  expect(logo?.getAttribute("data-model-vendor")).toBe(vendor);
  expect(logo?.querySelector("svg")).not.toBeNull();
  expect(screen.container.querySelector('[data-testid="provider"]')).toBeNull();
});

it("falls back to the provider logo for an unknown maker", async () => {
  await using screen = await render(
    <SidebarModelLogo
      modelSlug="grok-5"
      modelLabel="Grok 5"
      fallback={<i data-testid="provider" />}
    />,
    options,
  );
  expect(screen.container.querySelector("[data-model-vendor]")).toBeNull();
  expect(screen.container.querySelector('[data-testid="provider"]')).not.toBeNull();
});
