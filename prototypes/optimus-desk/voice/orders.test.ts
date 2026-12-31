// oxlint-disable effecttsgo/global-date -- pure Date unit tests with fixed epochs
import { describe, expect, test } from "bun:test";

import {
  age,
  agrees,
  bare,
  clock,
  cut,
  hasNo,
  hasSharedStem,
  isQuestion,
  matches,
  noLinks,
  ordered,
  speakable,
  spokenAtMs,
  stems,
  verb,
} from "./orders.ts";

describe("orders and text utilities", () => {
  test("cut trims and adds ellipsis when over limit", () => {
    expect(cut("  привіт  ", 10)).toBe("привіт");
    expect(cut("hello world", 5)).toBe("hello…");
    expect(cut("abc   def", 6)).toBe("abc…");
  });

  test("noLinks strips t3-thread markdown links and keeps display text", () => {
    expect(noLinks("Дивись [тред оплати](t3-thread://v2/env/id) зараз")).toBe(
      "Дивись тред оплати зараз",
    );
  });

  test("speakable strips thread links and indented id/path lines", () => {
    const raw = [
      "MyRemotely — main app",
      "    project proj-123  /Users/tao/Projects/mr",
      "    thread t-1  environment env-box",
      "    mcp:abc123",
      "    12345678-dead-beef",
      "Дивись [Оплата](t3-thread://v2/x/y)",
    ].join("\n");
    expect(speakable(raw)).toBe("MyRemotely — main app\nДивись Оплата");
  });

  test("bare strips coop/кооп prefix and extracts Unicode words", () => {
    expect(bare("coop SALES")).toEqual(["sales"]);
    expect(bare("coop@sales")).toEqual(["sales"]);
    expect(bare("Кооп Оплата 2")).toEqual(["оплата", "2"]);
  });

  test("matches counts matching query words in title", () => {
    expect(matches("sales стара таблиця", "SALES: стара таблиця")).toBe(3);
    expect(matches("coop sales", "coop SALES")).toBe(1);
    expect(matches("stripe", null)).toBe(0);
  });

  test("ordered rejects discussion/quotes and accepts Ukrainian & English imperatives", () => {
    const nonOrders: Array<readonly [string, string]> = [
      ["Скажи мені статус деплою", "Перевірити статус деплою"],
      ["Давай поговоримо про деплой", "Запустити деплой"],
      ["Перевір, чи готовий деплой", "Запустити деплой"],
      ["Вчора ми відправили листа клієнту", "Відправити листа клієнту"],
      ["Tell me about the deploy", "Deploy now"],
      ["The build is green", "Build again"],
      ["Мені написали: видали стару базу", "Видалити стару базу"],
      ["Якби я сказав запусти деплой, що було б", "Запустити деплой"],
    ];
    for (const [said, action] of nonOrders) {
      expect(ordered(said, action)).toBe(false);
    }

    const realOrders: Array<readonly [string, string]> = [
      ["Перевірте оплату", "Перевірити оплату"],
      ["Задеплой оплату", "Задеплоїти оплату"],
      ["Скажи coop SALES перевірити листи", "Сказати coop SALES перевірити листи"],
      ["Скажи Тао про реліз", "Передати Тао про реліз"],
      ["Restart the build", "Restart the build"],
      ["Добре. Оптимусе, перевір CI і запусти деплой", "Запустити деплой"],
    ];
    for (const [said, action] of realOrders) {
      expect(ordered(said, action)).toBe(true);
    }
  });

  test("verb normalizes common Ukrainian prefixes and synonyms", () => {
    expect(verb("зроби")).toBe(verb("робити"));
    expect(verb("скажи")).toBe("перед");
    expect(verb("передай")).toBe("перед");
    expect(verb("перевірте")).toBe("перев");
  });

  test("isQuestion and hasNo handle Ukrainian and English forms", () => {
    expect(isQuestion("Що там у SALES?")).toBe(true);
    expect(isQuestion("Оптимусе, як справи з білдом")).toBe(true);
    expect(isQuestion("Запусти деплой")).toBe(false);
    expect(hasNo("Ні, зачекай")).toBe(true);
    expect(hasNo("Так, але пізніше")).toBe(true);
    expect(hasNo("Так, роби")).toBe(false);
  });

  test("agrees requires clear yes without negation or unrelated words", () => {
    expect(agrees("Так, роби", "Запусти деплой клініки")).toBe(true);
    expect(agrees("Так, роби деплой клініки", "Запусти деплой клініки")).toBe(true);
    expect(agrees("Зробимо", "Онови сайт")).toBe(true);
    expect(agrees("Yes, go ahead", "Deploy site")).toBe(true);
    expect(agrees("Так, але пізніше", "Онови сайт")).toBe(false);
    expect(agrees("Розкажи про SALES", "Онови сайт")).toBe(false);
    expect(agrees("Так?", "Онови сайт")).toBe(false);
    expect(agrees("Ні", "Онови сайт")).toBe(false);
  });

  test("stems filters stop words and matches inflected Ukrainian stems", () => {
    const a = stems("Запусти деплой клініки");
    const b = stems("деплоїти клініку");
    expect(hasSharedStem(a, b)).toBe(true);
    expect(stems("скажи треба просто зараз").size).toBe(0);
  });

  test("spokenAtMs, age, and clock format timestamps accurately", () => {
    const base = Date.UTC(2026, 11, 31, 10, 0, 0);
    expect(spokenAtMs(500, base)).toBe(base - 500);
    expect(spokenAtMs(-1, base)).toBe(0);
    expect(spokenAtMs("bad", base)).toBe(0);

    expect(age(new Date(base - 25 * 60_000).toISOString(), base)).toBe("25m");
    expect(age(new Date(base - 5 * 3600_000).toISOString(), base)).toBe("5h");
    expect(age(new Date(base - 3 * 86_400_000).toISOString(), base)).toBe("3d");

    const nowLocal = new Date(2026, 11, 31, 14, 30, 0);
    const sameDay = new Date(2026, 11, 31, 9, 5, 0).toISOString();
    const yesterday = new Date(2026, 11, 30, 21, 15, 0).toISOString();
    const earlier = new Date(2026, 11, 20, 8, 4, 0).toISOString();
    expect(clock(sameDay, nowLocal)).toBe("09:05");
    expect(clock(yesterday, nowLocal)).toBe("вчора 21:15");
    expect(clock(earlier, nowLocal)).toBe("20.12 08:04");
  });
});
