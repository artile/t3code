import { describe, expect, it } from "vite-plus/test";

import {
  answeredPageNames,
  type NamedPage,
  signsForOtherCard,
  withoutSignature,
} from "./cardSignature.ts";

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
  const signs = (
    text: string,
    page: Parameters<typeof signsForOtherCard>[1],
    waiting: ReadonlyArray<NamedPage> | undefined,
    shown: ReadonlyArray<NamedPage> = [],
  ) => signsForOtherCard(text, page, { waiting, shown });
  const waiting = [
    { id: "gate-html", name: GATE },
    { id: "ask-html", name: ASK },
    { id: "own-html", name: "own" },
  ];

  it("lets a page sign only with its own name", () => {
    const page = { attachmentId: "own-html", cardName: "own" };
    expect(signs(yes("own"), page, waiting)).toBe(false);
    expect(signs("Just words", page, waiting)).toBe(false);
    expect(signs(yes("price"), page, waiting)).toBe(true);
    expect(signs(`${yes("own")}\n\n${yes(GATE)}`, page, waiting)).toBe(true);
    // A result that the reader saw is not listed any more, but it is still this page.
    expect(signs(yes("own"), page, [])).toBe(false);
    // The panel for files knows only the page's id; the thread tells its name.
    const file = { attachmentId: "seen-html" };
    const shown = [{ id: "seen-html", name: "seen" }];
    expect(signs(yes("seen"), file, waiting, shown)).toBe(false);
    expect(signs(yes("old"), file, waiting, shown)).toBe(true);
  });

  it("lets a page of unknown name sign, but with no name of another card", () => {
    const shown = [{ id: "seen-html", name: "seen" }, { id: "old-html" }];
    for (const page of [{ attachmentId: "old-html" }, {}]) {
      expect(signs(yes("reply-7"), page, waiting, shown)).toBe(false);
      for (const name of ["own", "seen", GATE, ASK, `ask-${"c3".repeat(16)}`])
        expect(signs(yes(name), page, waiting, shown), name).toBe(true);
    }
    expect(signs(yes(GATE), {}, undefined)).toBe(true);
  });

  it("takes a reserved name only from the card that waits under it", () => {
    for (const [id, name] of [
      ["gate-html", GATE],
      ["ask-html", ASK],
    ] as const) {
      expect(signs(yes(name), { attachmentId: id }, waiting)).toBe(false);
      // Another page says that it has the name.
      const forged = { attachmentId: "own-html", cardName: name };
      expect(signs(yes(name), forged, waiting)).toBe(true);
      expect(signs(yes(name), forged, [])).toBe(true);
      expect(signs(yes(name), forged, undefined)).toBe(true);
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
      expect(signs(line, page, waiting), line).toBe(true);
  });
});

describe("withoutSignature", () => {
  it("quotes each line that signs, whatever breaks the lines", () => {
    for (const mark of ["\n", "\r\n", "\r", "\u2028", "\u2029"]) {
      const plan = `# Plan${mark}✓ Так${mark}${mark}  — зі сторінки ${GATE}${mark}- зі сторінки b`;
      const quoted = withoutSignature(plan);
      expect(answeredPageNames(plan)).toEqual([GATE]);
      expect(answeredPageNames(quoted)).toEqual([]);
      expect(quoted).toContain(`>   — зі сторінки ${GATE}`);
      expect(quoted).toContain("> - зі сторінки b");
    }
    expect(withoutSignature(yes(GATE))).toBe(`✓ Так, надіслати\n\n> — зі сторінки ${GATE}`);
  });

  it("leaves other text as it is", () => {
    const text = "Дані зі сторінки оплати\n\n— і ще одне\n> цитата";
    expect(withoutSignature(text)).toBe(text);
  });
});
