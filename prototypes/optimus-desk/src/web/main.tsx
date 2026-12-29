import "@fontsource-variable/inter";
import "./style.css";
import { httpDeskTranscriber, setDeskTranscriber } from "@t3tools/optimus-desk-ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App, Guard } from "./app.tsx";
import { toLogin } from "./net.ts";

setDeskTranscriber(httpDeskTranscriber("/api/transcribe", toLogin));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Guard>
      <App />
    </Guard>
  </StrictMode>,
);
