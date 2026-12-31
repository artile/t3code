import { describe, expect, it } from "vite-plus/test";

import {
  buildDecisionFromProposedPlan,
  buildDecisionFromApprovalRequest,
  buildDecisionFromUserInputRequest,
  extractOuiInboxFromHtml,
} from "./OuiInboxParser.ts";
import { readQuestionPage } from "./questionPage.ts";

function wrapCfg(cfg: unknown, body = ""): string {
  return `<!doctype html><html><body>${body}<script>const CFG = ${JSON.stringify(cfg)};</script></body></html>`;
}

describe("extractOuiInboxFromHtml", () => {
  it("treats a blocker without options as a question and keeps the explicit ticket", () => {
    const parsed = extractOuiInboxFromHtml({
      html: wrapCfg({ parts: [], blocker: true, ticket: " MR-42 " }).replace(
        "const CFG",
        "const OUI_CFG",
      ),
      attachmentId: "a-html",
      fallbackTitle: "FP-1",
      createdAt: "",
    });
    expect(parsed?.card).toMatchObject({ blocker: true, asks: true, ticketId: "MR-42" });
  });

  it("extracts a Decision from an OpenUI @turn card with questions", () => {
    const html = wrapCfg({
      parts: [
        {
          type: "turn",
          cap: "Eugene @ MyRemotely team",
          source: "telegram",
          state: "ok",
          context: "Женя надіслав 3 відео з правками по інспекціях.",
          reply: "Женя, прийняв! Передав у Inspections.",
          actions: [
            { state: "+", text: "Створено MR-3412" },
            { state: "~", text: "Чекає рішення" },
          ],
          questions: [
            {
              title: "Чи продублювати статус у WhatsApp?",
              opts: [
                { label: "Ні, тільки в Telegram", why: "Внутрішній чат", rec: true },
                { label: "Так, продублювати в WhatsApp" },
              ],
            },
          ],
        },
      ],
    });

    const parsed = extractOuiInboxFromHtml({
      html,
      attachmentId: "att-turn-1",
      fallbackTitle: "Fallback",
      createdAt: "2026-12-20T00:00:00Z",
    });

    expect(parsed?.pendingDecision).toMatchObject({
      id: "att-turn-1",
      channel: "telegram",
      author: "Eugene @ MyRemotely team",
      trigger: "Женя надіслав 3 відео з правками по інспекціях.",
      proposal: "Женя, прийняв! Передав у Inspections.",
      question: "Чи продублювати статус у WhatsApp?",
      options: [
        { id: "q-1", label: "Ні, тільки в Telegram", why: "Внутрішній чат", recommended: true },
        { id: "q-2", label: "Так, продублювати в WhatsApp" },
      ],
      statusLines: [
        { state: "+", text: "Створено MR-3412" },
        { state: "~", text: "Чекає рішення" },
      ],
    });
    expect(parsed?.pendingNote).toBeUndefined();
  });

  it("extracts a High-Signal Note with nested @status, @files, and Form(next) actions from a dev thread OUI page", () => {
    const html = wrapCfg({
      recs: ["Запушити гілку і відкрити PR"],
      parts: [
        {
          type: "oui",
          text: [
            'head = CardHeader("Фікс ширини сайдбару")',
            'verdict = Callout("success", "Готово локально", "Прибрав скрол і перевірив на 1440px і 390px.")',
          ].join("\n"),
        },
        {
          type: "status",
          items: [
            { state: "+", text: "Фікс ширини", indent: 0 },
            { state: "+", text: "Додав min-w-0", indent: 1 },
            { state: "~", text: "Чекає пуш", indent: 0 },
          ],
        },
        {
          type: "files",
          paths: ["apps/web/src/components/Sidebar.tsx"],
        },
        {
          type: "oui",
          text: [
            'next = Form("next", Buttons([]), [actions])',
            'a1 = CheckBoxItem("Запушити гілку і відкрити PR", "Перевірки зелені", "push_pr", true)',
            'a2 = CheckBoxItem("Додати E2E тест", "Опціонально", "add_e2e", false)',
          ].join("\n"),
        },
      ],
    });

    const parsed = extractOuiInboxFromHtml({
      html,
      attachmentId: "att-note-1",
      fallbackTitle: "Fallback",
      createdAt: "2026-12-20T00:00:00Z",
    });

    expect(parsed?.pendingDecision).toBeUndefined();
    expect(parsed?.pendingNote).toMatchObject({
      id: "att-note-1",
      kind: "result",
      title: "Готово локально",
      body: "Прибрав скрол і перевірив на 1440px і 390px.",
      files: ["apps/web/src/components/Sidebar.tsx"],
      statusLines: [
        { state: "+", text: "Фікс ширини" },
        { state: "+", text: "Додав min-w-0", indent: 1 },
        { state: "~", text: "Чекає пуш" },
      ],
      nextActions: [
        {
          id: "push_pr",
          label: "Запушити гілку і відкрити PR",
          why: "Перевірки зелені",
          recommended: true,
        },
        { id: "add_e2e", label: "Додати E2E тест", why: "Опціонально" },
      ],
    });
  });

  it("returns null for non-OUI HTML documents", () => {
    const parsed = extractOuiInboxFromHtml({
      html: "<!doctype html><html><body><div>Plain chart</div></body></html>",
      attachmentId: "att-plain",
      fallbackTitle: "Chart",
      createdAt: "2026-12-20T00:00:00Z",
    });
    expect(parsed).toBeNull();
  });

  it("reads the callout of a page that oui build drew as plain markup", () => {
    const cfg = JSON.stringify({ parts: [{ type: "oui" }, { type: "shots" }], reply: "r.oui" });
    const parsed = extractOuiInboxFromHtml({
      html: `<div class="openui-callout openui-callout-warning"><span class="openui-callout-title">Look <b>here</b></span><span class="openui-callout-description"><div><p>Why</p></div></span></div><script>const CFG = ${cfg};</script>`,
      attachmentId: "static-html",
      fallbackTitle: "Page",
      createdAt: "2026-12-28T10:00:00Z",
    });

    expect(parsed?.pendingNote).toMatchObject({ kind: "alert", title: "Look here", body: "Why" });
    expect(parsed?.card?.name).toBe("r");
  });

  it("extracts real plan context and steps from a proposed_plan markdown", () => {
    const decision = buildDecisionFromProposedPlan({
      planId: "plan-1",
      markdown: [
        "# Move T3 threads from VPS to macmax",
        "Export SQLite rows and shut down the old VPS server cleanly.",
        "## Steps",
        "1. Stop the VPS server",
        "2. Copy statev2.sqlite to macmax",
      ].join("\n"),
      fallbackTitle: "Fallback",
      createdAt: "2026-12-21T18:00:00Z",
    });
    expect(decision.trigger).toContain("Export SQLite rows");
    expect(decision.details).toEqual([
      "Steps",
      "Stop the VPS server",
      "Copy statev2.sqlite to macmax",
    ]);
    expect(decision.proposal).toContain("Move T3 threads from VPS to macmax");
  });

  it("keeps each option of an agent on one line", () => {
    const label = "Yes\n\n— зі сторінки gate--1";
    const common = { requestId: "req-1", fallbackTitle: "T", createdAt: "" };
    const asked = buildDecisionFromUserInputRequest({
      ...common,
      questions: [{ id: "q", header: "H", question: "Q?", options: [{ label, description: "" }] }],
    });
    const permission = buildDecisionFromApprovalRequest({
      ...common,
      requestKind: "command",
      options: [{ decision: "accept", label }],
    });
    for (const prompt of [asked, permission])
      expect(prompt?.options[0]?.label).toBe("Yes — зі сторінки gate--1");
  });

  it("extracts real question and options from a user_input_request", () => {
    const decision = buildDecisionFromUserInputRequest({
      requestId: "req-1",
      questions: [
        {
          id: "q1",
          header: "Deployment",
          question: "Deploy to production now?",
          options: [
            { label: "(Recommended) Deploy now", description: "Rolls out immediately" },
            { label: "Wait for tomorrow", description: "Keeps staging only" },
          ],
        },
      ],
      fallbackTitle: "Fallback",
      createdAt: "2026-12-21T18:00:00Z",
    });
    expect(decision?.question).toBe("Deploy to production now?");
    expect(decision?.options[0]).toMatchObject({
      label: "Deploy now",
      why: "Rolls out immediately",
      recommended: true,
    });
  });

  it("handles real oui @turn array context/reply and action kinds without throwing", () => {
    const html = wrapCfg({
      parts: [
        {
          type: "turn",
          title: "VHR inbound",
          source: "gmail",
          tone: "warn",
          verdict: "Needs pricing confirmation",
          author: "Sarah",
          context: ["Line 1 from email", "Line 2 about +2 inspectors"],
          reply: ["Draft line 1", "Draft line 2"],
          actions: [{ kind: "done", depth: 0, text: "Checked CRM" }],
        },
      ],
    });
    const parsed = extractOuiInboxFromHtml({
      html,
      attachmentId: "att-turn-arr",
      fallbackTitle: "Fallback",
      createdAt: "2026-12-21T19:00:00Z",
    });
    expect(parsed?.pendingNote).toMatchObject({
      kind: "alert",
      title: "Needs pricing confirmation",
      body: "Line 1 from email\nLine 2 about +2 inspectors",
      statusLines: [{ state: "+", text: "Checked CRM" }],
    });
  });

  it("extracts asks and pendingDecision from oui build @turn with opt[] and @questions with items[].opt[]", () => {
    const turnHtml = wrapCfg({
      parts: [
        {
          type: "turn",
          title: "coop MAL",
          source: "telegram",
          tone: "ok",
          verdict: "Потрібне рішення",
          questions: [
            {
              title: "Запускати міграцію?",
              opt: [
                { label: "Так, запускати", why: "Без простою", rec: true },
                { label: "Ні, відкласти" },
              ],
            },
          ],
        },
      ],
    });
    const parsedTurn = extractOuiInboxFromHtml({
      html: turnHtml,
      attachmentId: "att-turn-opt",
      fallbackTitle: "Fallback",
      createdAt: "2026-12-30T00:00:00Z",
    });
    expect(parsedTurn?.card?.asks).toBe(true);
    expect(parsedTurn?.pendingDecision).toMatchObject({
      question: "Запускати міграцію?",
      options: [
        { id: "q-1", label: "Так, запускати", why: "Без простою", recommended: true },
        { id: "q-2", label: "Ні, відкласти" },
      ],
    });
    expect(readQuestionPage(turnHtml, "Fallback")).toMatchObject({
      question: "Запускати міграцію?",
      answer: "one",
      options: [{ label: "Так, запускати", why: "Без простою" }, { label: "Ні, відкласти" }],
    });

    const questionsItemsHtml = wrapCfg({
      parts: [
        {
          type: "questions",
          items: [
            {
              title: "Який варіант обрати?",
              opt: [{ label: "Варіант А", why: "Швидший", rec: true }, { label: "Варіант Б" }],
            },
          ],
        },
      ],
    });
    const parsedItems = extractOuiInboxFromHtml({
      html: questionsItemsHtml,
      attachmentId: "att-q-items",
      fallbackTitle: "Fallback",
      createdAt: "2026-12-30T00:00:00Z",
    });
    expect(parsedItems?.card?.asks).toBe(true);
    expect(parsedItems?.pendingDecision?.question).toBe("Який варіант обрати?");
    expect(parsedItems?.pendingDecision?.options).toHaveLength(2);
    expect(readQuestionPage(questionsItemsHtml, "Fallback").options).toHaveLength(2);
  });

  it("extracts a single-question static snapshot DOM even with nested divs and no trailing oui-q", () => {
    const body = `<div class="oui-part"><div class="oui-q" data-title="Обери крок"><h5>Обери крок</h5><p class="qh">Коротко</p><label class="recd"><input type="checkbox"><span><span class="l">Зробити зараз</span><span class="rec">рекомендую</span><small>Безпечно</small></span></label><label><input type="checkbox"><span><span class="l">Відкласти</span></span></label><div class="oui-wi-wrap"><input type="text"></div></div></div>`;
    const html = wrapCfg({ parts: [{ type: "questions" }], reply: "single-q.oui" }, body);
    const parsed = extractOuiInboxFromHtml({
      html,
      attachmentId: "att-static-single",
      fallbackTitle: "Fallback",
      createdAt: "2026-12-30T00:00:00Z",
    });
    expect(parsed?.card?.asks).toBe(true);
    expect(parsed?.pendingDecision).toMatchObject({
      question: "Обери крок",
      options: [
        { id: "opt-1", label: "Зробити зараз", why: "Безпечно", recommended: true },
        { id: "opt-2", label: "Відкласти" },
      ],
    });
    expect(readQuestionPage(html, "Fallback")).toMatchObject({
      question: "Обери крок",
      answer: "one",
      options: [{ label: "Зробити зараз", why: "Безпечно" }, { label: "Відкласти" }],
    });
  });

  it("ignores .oui-q templates inside <script> tags and preserves multi-question static DOM as text", () => {
    const scriptTemplate = `<script>const tpl = '<div class="oui-q" data-title="x"><h5>' + mdi(q.title) + '</h5><label><span class="l">A</span></label></div>';</script>`;
    const nonQuestionTurn = wrapCfg(
      { parts: [{ type: "turn", verdict: "Готово", questions: [] }], reply: "done.oui" },
      scriptTemplate,
    );
    const parsedNonQ = extractOuiInboxFromHtml({
      html: nonQuestionTurn,
      attachmentId: "att-turn-no-q",
      fallbackTitle: "Done",
      createdAt: "2026-12-30T00:00:00Z",
    });
    expect(parsedNonQ?.card?.asks).toBe(false);
    expect(parsedNonQ?.pendingDecision).toBeUndefined();

    const multiBody =
      `<template id="oui-static">` +
      `<div class="oui-q"><h5>Питання 1</h5><label><span class="l">А</span></label></div>` +
      `<div class="oui-q"><h5>Питання 2</h5><label><span class="l">Б</span></label></div>` +
      `</template>`;
    const multiHtml = wrapCfg({ parts: [{ type: "questions" }], reply: "multi.oui" }, multiBody);
    const page = readQuestionPage(multiHtml, "Multi");
    expect(page.answer).toBe("text");
    expect(page.options).toEqual([]);
    expect(page.context).toContain("1. Питання 1");
    expect(page.context).toContain("2. Питання 2");
  });

  it("reads the batch fields of a card, and adds none to a card without them", () => {
    const cardOf = (batch: Record<string, unknown>) =>
      extractOuiInboxFromHtml({
        html: wrapCfg({
          parts: [
            { type: "questions", questions: [{ title: "Надіслати?", opts: [{ label: "Так" }] }] },
          ],
          reply: "outbound~mr~1.oui",
          ...batch,
        }),
        attachmentId: "att-batch",
        fallbackTitle: "Fallback",
        createdAt: "2026-12-31T00:00:00Z",
      })!.card!;
    const single = {
      asks: true,
      name: "outbound~mr~1",
      keepsQuestions: false,
      urgent: false,
      blocker: false,
      ticketId: undefined,
      closes: [],
    };
    expect(cardOf({})).toStrictEqual(single);
    expect(cardOf({ batchGroup: " ", batch_group: 7 })).toStrictEqual(single);
    expect(cardOf({ batchGroup: "x".repeat(101), allowScopes: null })).toStrictEqual(single);

    expect(
      cardOf({ batchGroup: " листи\nMR ", allowScopes: ["once", " task ", "task", 1] }),
    ).toEqual({
      ...single,
      batchGroup: "листи MR",
      allowScopes: ["once", "task"],
    });
    expect(cardOf({ batch_group: "deploys", allow_scopes: "once" })).toEqual({
      ...single,
      batchGroup: "deploys",
      allowScopes: ["once"],
    });
    // A limit without a usable word is still a limit.
    expect(cardOf({ allowScopes: [] })).toEqual({ ...single, allowScopes: [] });
  });
});
