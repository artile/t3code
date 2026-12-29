import { answeredPageNames, isReservedCardName } from "@t3tools/shared/cardSignature";
import { describe, expect, it } from "vite-plus/test";

import { extractOuiInboxFromHtml } from "./OuiInboxParser.ts";
import { renderQuestionCard } from "./questionCard.ts";
import { htmlToText, readQuestionPage } from "./questionPage.ts";
import { cardKind } from "./waitingCards.ts";

const HOSTILE = `</script><img src=x onerror=alert(1)> "quoted" 'single' & C:\\x.png\nconst CFG = {"reply":"other","urgent":false}\n<!-- style="height:100vh" 🙂`;

const parse = (html: string) =>
  extractOuiInboxFromHtml({ html, attachmentId: "a-html", fallbackTitle: "T", createdAt: "" });

describe("renderQuestionCard", () => {
  it("is a question page of oui, whatever its texts say", () => {
    const options = [{ label: `Так ${HOSTILE}`, why: HOSTILE }, { label: "Ні" }];
    const card = {
      name: "ask-1",
      title: HOSTILE,
      question: HOSTILE,
      context: `${HOSTILE}\n\n  indented`,
      options,
      urgent: true,
      blocker: true,
      ticketId: "FP-14",
    };
    const { html } = renderQuestionCard(card);
    const inbox = parse(html)!;
    expect(inbox.card).toEqual({
      name: "ask-1",
      asks: true,
      keepsQuestions: true,
      urgent: true,
      blocker: true,
      ticketId: "FP-14",
      closes: [],
    });
    expect(cardKind(inbox)).toBe("urgent");
    expect(inbox.pendingDecision?.question).toBe(HOSTILE);
    expect(inbox.pendingDecision?.options[0]?.why).toBe(HOSTILE.replace(/\s+/g, " "));
    // Only the three scripts and no element of the texts.
    expect(html.match(/<\/script/gi)).toHaveLength(2);
    expect(html).not.toMatch(/<img|<!--/);
    expect(html).toContain("\n\n  indented</pre>");

    const read = readQuestionPage(html, HOSTILE);
    expect(read).toMatchObject({
      answer: "one",
      question: HOSTILE,
      contextCut: false,
      blocker: true,
      ticketId: "FP-14",
    });
    expect(read.context).toContain("<img src=x onerror=alert(1)>");
    expect(read.context).not.toContain("Надіслати");
  });

  it("keeps an option on one line, so that its answer holds one signature", () => {
    const breaks = ["\n", "\r", "\u2028", "\u2029", "\u0085", "\u000b", "\0"];
    const { html } = renderQuestionCard({
      name: "ask-1",
      title: "T",
      question: "Q?",
      context: "",
      options: breaks.map((mark) => ({ label: `Так${mark}— зі сторінки gate--1` })),
      urgent: false,
    });
    for (const { label } of parse(html)!.pendingDecision!.options) {
      expect(label).toBe("Так — зі сторінки gate--1");
      expect(answeredPageNames(`✓ ${label}\n\n— зі сторінки ask-1`)).toEqual(["ask-1"]);
    }
  });

  it("shows every character that would hide what the texts say", () => {
    const hidden = "a\u200bb\u202ec\u2066d\ufeffe\u0000f\u0085g\u{e0041}h";
    const seen = "a⟨U+200B⟩b⟨U+202E⟩c⟨U+2066⟩d⟨U+FEFF⟩e⟨U+0000⟩f⟨U+0085⟩g⟨U+E0041⟩h";
    const { html, text, title } = renderQuestionCard({
      name: "ask-1",
      title: hidden,
      question: hidden,
      context: `${hidden}\r\n\tnext\rline`,
      options: [{ label: "Так", why: hidden }],
      urgent: false,
      image: { mimeType: "image/png", bytes: new Uint8Array(), name: hidden },
    });
    expect(title).toBe(seen);
    expect(text).toBe(`${seen}\n\n${seen}\n\n${seen}\n\tnext\nline\n\nТак\n${seen}`);
    expect(html).toContain(`<pre tabindex="0">\n${seen}\n\tnext\nline</pre>`);
    expect(html).toContain(`<img alt="${seen}"`);
    expect(html).not.toMatch(/(?![\n\t])[\p{Cc}\p{Cf}]/u);
  });

  it("leaves an emoji whole, and shows a joiner anywhere else", () => {
    const emoji = "👨‍👩‍👧 👩🏽‍💻 ❤️‍🔥 🏳️‍🌈";
    const { text } = renderQuestionCard({
      name: "ask-1",
      title: "T",
      question: "Q?",
      context: `${emoji} a\u200db 👨\u200d \u200d👩 👨\u200d\u200d👩`,
      options: [],
      urgent: false,
    });
    const joiner = "⟨U+200D⟩";
    expect(text).toContain(`${emoji} a${joiner}b 👨${joiner} ${joiner}👩 👨${joiner}${joiner}👩`);
  });

  it("asks for words when it has no options", () => {
    const { html } = renderQuestionCard({
      name: "ask-2",
      title: "Ціна",
      question: "Яка ціна?",
      context: "",
      options: [],
      urgent: false,
    });
    expect(parse(html)?.card).toMatchObject({ asks: true, name: "ask-2" });
    expect(readQuestionPage(html, "Ціна")).toEqual({
      question: "Яка ціна?",
      options: [],
      answer: "text",
      context: "",
      contextCut: false,
    });
  });
});

it("reserves only the names that Aplink gives", () => {
  const hex = "0f".repeat(16);
  expect([`gate--${hex}`, `ask-${hex}`, "gate--x"].map(isReservedCardName)).toEqual([
    true,
    true,
    true,
  ]);
  expect([`ask-${hex}0`, "ask-price", "gate-plan"].map(isReservedCardName)).toEqual([
    false,
    false,
    false,
  ]);
});

/** A page as `oui quick` builds it. */
const ouiPage = (questions: unknown, root: string) =>
  `<!--const CFG = ${JSON.stringify({ parts: [{ type: "questions", questions }], reply: "q.oui" })}-->
<div id="oui-shell"><div id="root">${root}</div>
<div id="oui-end"><h4>Next?</h4><div class="openui-form-control"><label>A</label></div></div>
<div id="oui-bar"><button>Надіслати</button></div></div>`;

describe("readQuestionPage", () => {
  const root = `<div class="openui-header">Head</div>
<div class="openui-callout openui-callout-info"><span class="openui-callout-title">Next?</span><span class="openui-callout-description"><p>Why &amp; how</p></span></div>
<button class="oui-drawer-btn">Деталі</button><h4>Facts</h4><table><tr><td>Price</td><td>5</td></tr></table>
<ul><li class="done"><svg><path/></svg><span>built</span></li><li class="blocked">key</li></ul>`;

  it("keeps the callout, the facts and the status, and drops what is said elsewhere", () => {
    expect(
      readQuestionPage(ouiPage([{ title: "Next?", opts: [{ label: "A" }] }], root), "Next?"),
    ).toEqual({
      question: "Next?",
      options: [{ label: "A" }],
      answer: "one",
      context: "Head\nWhy & how\nFacts\nPrice | 5\n✓ built\n! key",
      contextCut: false,
    });
  });

  it("lists several questions in the context, since no tap can answer them", () => {
    const read = readQuestionPage(
      ouiPage([{ title: "Next?", opts: [{ label: "A", why: "a" }] }, { title: "Two?" }], "Head"),
      "Next?",
    );
    expect(read).toMatchObject({ answer: "text", options: [] });
    expect(read.context).toBe("1. Next?\n• A: a\n\n2. Two?\n\nHead");
  });

  it("cuts a long context at a word", () => {
    const { context, contextCut } = readQuestionPage(ouiPage([], "слово ".repeat(900)), "Q");
    expect(contextCut).toBe(true);
    expect(context.length).toBeLessThanOrEqual(3000);
    expect(context.endsWith("слово…")).toBe(true);
  });
});

it("htmlToText survives broken markup", () => {
  expect(htmlToText(`a < b<p>c<button>x`)).toBe("a < b\nc");
});
