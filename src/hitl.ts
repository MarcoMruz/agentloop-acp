import type { HITLDecision } from "./agentloop-client.js";

/** Classify an AgentLoop HITL option string as an ACP PermissionOptionKind. */
export function classifyHitlOption(opt: string): "reject_always" | "allow_once" | "reject_once" {
  const o = opt.toLowerCase();
  if (o.includes("abort")) return "reject_always";
  if (o.includes("approve") || o.includes("allow") || o.includes("yes")) return "allow_once";
  return "reject_once";
}

/** Map an ACP requestPermission response back to an AgentLoop HITLDecision. */
export function hitlDecisionFromResponse(outcome: unknown, options: string[]): HITLDecision {
  const o = outcome as Record<string, unknown> | null | undefined;
  if (o?.["outcome"] === "cancelled") return "abort";

  if (o?.["outcome"] === "selected" && o?.["optionId"]) {
    const idx = parseInt((o["optionId"] as string).replace("opt-", ""), 10);
    const opt = options[idx];
    if (opt) {
      const lower = opt.toLowerCase();
      if (lower.includes("approve") || lower.includes("allow") || lower.includes("yes")) return "approve";
      if (lower.includes("abort")) return "abort";
    }
  }

  return "deny";
}
