const form = document.getElementById("form");
const field = document.getElementById("code");
const enter = document.getElementById("enter");
const problem = document.getElementById("problem");

const PROBLEMS = {
  403: "Код не підійшов: він уже використаний або старший за 10 хвилин. Зроби новий: desk login.",
  429: "Забагато хибних спроб. Правильний код усе одно спрацює.",
};

// The code leaves the address bar and the history at once. Only the button uses it up.
const code = location.hash.slice(1);
if (code) {
  history.replaceState(null, "", "/login");
  field.value = code;
  document.getElementById("hint").textContent = "Код уже тут. Натисни «Увійти».";
  enter.focus();
}

// A link from another site comes without the strict cookie, so ask again from here.
void fetch("/", { redirect: "manual" }).then((page) => {
  if (page.ok) location.replace("/");
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  enter.disabled = true;
  problem.textContent = "";
  const given = field.value.trim();
  try {
    const reply = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: given.slice(given.lastIndexOf("#") + 1) }),
    });
    if (reply.ok) return location.replace("/");
    problem.textContent = PROBLEMS[reply.status] ?? `Сервер відмовив: ${reply.status}.`;
  } catch {
    problem.textContent = "Сервер не відповідає. Перевір, чи ти в tailnet.";
  }
  enter.disabled = false;
});
