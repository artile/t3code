// oxlint-disable effecttsgo/global-fetch -- a plain page, with no Effect runtime
import "./style.css";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const code = $<HTMLInputElement>("code");
const enter = $<HTMLButtonElement>("enter");
const problem = $("problem");
const hint = $("hint");

/** `#code=…`, or the bare code. It leaves the address bar before anything else happens. */
function takeCode() {
  const fragment = decodeURIComponent(location.hash.slice(1));
  if (!fragment) return "";
  history.replaceState(null, "", location.pathname);
  return new URLSearchParams(fragment).get("code") ?? fragment;
}
function show() {
  const given = takeCode();
  if (given) code.value = given;
  hint.textContent = code.value
    ? "Код уже тут. Натисни «Увійти», і цей пристрій запам'ятає тебе."
    : "Встав одноразовий код із посилання для входу.";
  if (code.value) enter.focus();
  else code.focus();
}
window.addEventListener("hashchange", show);
show();

$("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  // A whole link in the field works too.
  const text = code.value.trim().replace(/^.*#(?:code=)?/, "");
  if (!text) {
    problem.textContent = "Встав код.";
    code.focus();
    return;
  }
  enter.disabled = true;
  enter.textContent = "Входжу…";
  problem.textContent = "";
  try {
    const answer = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: text }),
    });
    if (answer.ok) return location.replace("/");
    problem.textContent =
      answer.status === 429
        ? "Забагато спроб. Зачекай хвилину і спробуй ще."
        : answer.status < 500
          ? "Код не підійшов: він уже використаний або прострочений. Візьми новий."
          : "Сервер не впорався. Спробуй ще раз.";
  } catch {
    problem.textContent = "Немає зв'язку із сервером. Перевір Tailscale і спробуй ще раз.";
  }
  enter.disabled = false;
  enter.textContent = "Увійти";
});
