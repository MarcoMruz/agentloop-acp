import { describe, it, expect } from "vitest";
import { classifyHitlOption, hitlDecisionFromResponse } from "../src/hitl.js";

describe("classifyHitlOption", () => {
  it("classifies abort options as reject_always", () => {
    expect(classifyHitlOption("Abort")).toBe("reject_always");
    expect(classifyHitlOption("abort task")).toBe("reject_always");
    expect(classifyHitlOption("ABORT")).toBe("reject_always");
  });

  it("classifies approve/allow/yes options as allow_once", () => {
    expect(classifyHitlOption("Approve")).toBe("allow_once");
    expect(classifyHitlOption("Allow")).toBe("allow_once");
    expect(classifyHitlOption("Yes")).toBe("allow_once");
    expect(classifyHitlOption("approve once")).toBe("allow_once");
  });

  it("classifies deny/no options as reject_once", () => {
    expect(classifyHitlOption("Deny")).toBe("reject_once");
    expect(classifyHitlOption("No")).toBe("reject_once");
    expect(classifyHitlOption("reject")).toBe("reject_once");
    expect(classifyHitlOption("skip")).toBe("reject_once");
  });
});

describe("hitlDecisionFromResponse", () => {
  const options = ["Approve", "Deny", "Abort"];

  it("returns abort when outcome is cancelled", () => {
    expect(hitlDecisionFromResponse({ outcome: "cancelled" }, options)).toBe("abort");
  });

  it("returns approve when approve option is selected", () => {
    expect(hitlDecisionFromResponse({ outcome: "selected", optionId: "opt-0" }, options)).toBe("approve");
  });

  it("returns deny when deny option is selected", () => {
    expect(hitlDecisionFromResponse({ outcome: "selected", optionId: "opt-1" }, options)).toBe("deny");
  });

  it("returns abort when abort option is selected", () => {
    expect(hitlDecisionFromResponse({ outcome: "selected", optionId: "opt-2" }, options)).toBe("abort");
  });

  it("returns deny for null/undefined outcome", () => {
    expect(hitlDecisionFromResponse(null, options)).toBe("deny");
    expect(hitlDecisionFromResponse(undefined, options)).toBe("deny");
  });

  it("returns deny when optionId index is out of range", () => {
    expect(hitlDecisionFromResponse({ outcome: "selected", optionId: "opt-99" }, options)).toBe("deny");
  });

  it("handles empty options array gracefully", () => {
    expect(hitlDecisionFromResponse({ outcome: "selected", optionId: "opt-0" }, [])).toBe("deny");
  });
});
