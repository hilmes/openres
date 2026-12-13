"use client";

import { useEffect } from "react";
import { createAgent, registerTools } from "@ui-sdk/react/agent";

declare global {
  interface Window {
    agent?: ReturnType<typeof createAgent>;
  }
}

export function AgentBridge() {
  useEffect(() => {
    const agent = createAgent();
    window.agent = agent;
    const unregister = registerTools(agent, { allow: (step) => !step.confirm });
    return () => {
      unregister();
      if (window.agent === agent) delete window.agent;
    };
  }, []);
  return null;
}
