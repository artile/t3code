// Proto replaces index.html's /src/bootstrap.ts with this file. The top window becomes the host
// page (frame + feedback bar); the frame installs the World and boots the real app.
import { mountHost } from "./host";

const params = new URLSearchParams(location.search);
const isHost = window.top === window && params.get("proto") !== "bare";

if (isHost) {
  mountHost();
} else {
  const { startWorld } = await import("../world");
  await startWorld();
  await import("../../src/bootstrap");
}
