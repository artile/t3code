import "./style.css";
import { httpDeskTranscriber, setDeskTranscriber } from "@t3tools/optimus-desk-ui/dictation";
import {
  httpDeskFileUploader,
  httpDeskLatestScreenshotLoader,
  setDeskFileUploader,
  setDeskLatestScreenshotLoader,
} from "@t3tools/optimus-desk-ui/photos";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App, Guard } from "./app.tsx";
import { markAuthDenied, toLogin } from "./net.ts";
import { armSplash } from "./splash.ts";

setDeskTranscriber(httpDeskTranscriber("/api/transcribe", toLogin));
setDeskFileUploader(httpDeskFileUploader("/api/attachments/upload", toLogin));
setDeskLatestScreenshotLoader(
  httpDeskLatestScreenshotLoader("/api/screenshots/latest", toLogin, markAuthDenied),
);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Guard>
      <App />
    </Guard>
  </StrictMode>,
);

// Arm and pre-warm the Canvas 2D portal after React schedules initial mount so the App Shell
// commits and starts front card fetch without waiting on backing-store allocation.
requestAnimationFrame(() => armSplash());
