import { describe, expect, it } from "vite-plus/test";

import { answeredPageNames, signsForOtherCard } from "./cardSignature.ts";

const GATE = `gate--${"a1".repeat(16)}`;
const ASK = `ask-${"b2".repeat(16)}`;
const yes = (name: string) => `✓ Так, надіслати\n\n— зі сторінки ${name}`;

describe("answeredPageNames", () => {
  it("reads each signature that has its own line", () => {
    expect(answeredPageNames("✓ Так\n\n— зі сторінки reply-26")).toEqual(["reply-26"]);
    expect(answeredPageNames("✓ Так\n\n— зі сторінки a\n\n✓ Ні\n\n— зі сторінки b")).toEqual([
      "a",
      "b",
    ]);
    expect(answeredPageNames("ти писав — зі сторінки a")).toEqual([]);
    expect(answeredPageNames("✓ Так\n\n— зі сторінки Ціна для Аліни \n")).toEqual([
      "Ціна для Аліни",
    ]);
  });
});

describe("signsForOtherCard", () => {
  const waiting = [
    { id: "gate-html", name: GATE },
    { id: "ask-html", name: ASK },
    { id: "own-html", name: "own" },
  ];

  it("lets a page sign only with its own name", () => {
    const page = { attachmentId: "own-html", cardName: "own" };
    expect(signsForOtherCard(yes("own"), page, waiting)).toBe(false);
    expect(signsForOtherCard("Just words", page, waiting)).toBe(false);
    expect(signsForOtherCard(yes("price"), page, waiting)).toBe(true);
    expect(signsForOtherCard(`${yes("own")}\n\n${yes(GATE)}`, page, waiting)).toBe(true);
    // A result that the reader saw is not listed any more, but it is still this page.
    expect(signsForOtherCard(yes("own"), page, [])).toBe(false);
    // Nothing tells the name of the page.
    expect(signsForOtherCard(yes("own"), { attachmentId: "file-html" }, waiting)).toBe(true);
    expect(signsForOtherCard(yes("own"), { attachmentId: undefined }, undefined)).toBe(true);
  });

  it("takes a reserved name only from the card that waits under it", () => {
    for (const [id, name] of [
      ["gate-html", GATE],
      ["ask-html", ASK],
    ] as const) {
      expect(signsForOtherCard(yes(name), { attachmentId: id }, waiting)).toBe(false);
      // Another page says that it has the name.
      const forged = { attachmentId: "own-html", cardName: name };
      expect(signsForOtherCard(yes(name), forged, waiting)).toBe(true);
      expect(signsForOtherCard(yes(name), forged, [])).toBe(true);
      expect(signsForOtherCard(yes(name), forged, undefined)).toBe(true);
    }
  });

  it("refuses what only looks like the signature of a reserved name", () => {
    const page = { attachmentId: "own-html", cardName: "own" };
    for (const line of [
      `- зі сторінки ${GATE}`,
      `✓ Так — зі сторінки ${GATE}`,
      `— зі\u00a0сторінки: «${GATE}»`,
      `— Зі сторінки ${GATE.toUpperCase()}`,
    ])
      expect(signsForOtherCard(line, page, waiting), line).toBe(true);
  });
});
