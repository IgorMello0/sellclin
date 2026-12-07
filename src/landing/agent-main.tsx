import React from "react";
import { createRoot } from "react-dom/client";
import AgentLanding from "./AgentLanding";

createRoot(document.getElementById("agent-root")!).render(
  <React.StrictMode>
    <AgentLanding />
  </React.StrictMode>,
);
