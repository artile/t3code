import "@fontsource-variable/inter";
import "./style.css";
import { httpDeskTranscriber, setDeskTranscriber } from "@t3tools/optimus-desk-ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App, Guard } from "./app.tsx";
import { toLogin } from "./net.ts";
import { armSplash } from "./splash.ts";

setDeskTranscriber(httpDeskTranscriber("/api/transcribe", toLogin));
armSplash();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Guard>
      <App />
    </Guard>
  </StrictMode>,
);
