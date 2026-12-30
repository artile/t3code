// Before the first paint, and no inline script: the page's CSP forbids those.
const dark = matchMedia("(prefers-color-scheme: dark)");
const apply = () => document.documentElement.classList.toggle("dark", dark.matches);
dark.addEventListener("change", apply);
apply();

// Last-resort splash guard if the main module fails to load or execute.
setTimeout(() => {
  if (document.documentElement.dataset.splash) return;
  document.getElementById("optimus-splash")?.remove();
  document.documentElement.dataset.splash = "done";
}, 4500);
