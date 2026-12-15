// Proto replaces index.html's /src/bootstrap.ts with this file. The top window becomes the host
// page (frame + feedback bar); the frame installs the World and boots the real app.
import { APP_APPEARANCE_KEY, mountHost, PROTO_THEME_KEY } from "./host";

const params = new URLSearchParams(location.search);
const isHost = window.top === window && params.get("proto") !== "bare";

if (isHost) {
  mountHost();
} else {
  // The proto shows the stock theme in the appearance the bar picked (dark unless set to light),
  // through the app's own appearance setting, before the app reads it.
  let appearance = "dark";
  try {
    appearance = localStorage.getItem(PROTO_THEME_KEY) === "light" ? "light" : "dark";
    localStorage.setItem(APP_APPEARANCE_KEY, appearance);
  } catch {}
  document.documentElement.classList.toggle("dark", appearance === "dark");
  const { startWorld } = await import("../world");
  await startWorld();
  await import("../../src/bootstrap");
}
