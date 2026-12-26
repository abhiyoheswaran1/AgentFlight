import { describe, expect, it } from "vitest";
import { safeAnchorId, stableAnchorId } from "../../src/core/ids.js";
import { assertSafeSessionId, isSafeSessionId } from "../../src/core/session-id.js";

describe("anchor ids", () => {
  it("keeps simple safe ids readable", () => {
    expect(safeAnchorId("Proof gap: auth contract")).toBe("proof-gap-auth-contract");
  });

  it("uses collision-safe ids when punctuation changes meaning", () => {
    expect(stableAnchorId("src/a_b.ts")).toBe("src-1b-a-2n-b-1a-ts");
    expect(stableAnchorId("src/a-b.ts")).toBe("src-1b-a-19-b-1a-ts");
  });

  it("normalizes slash direction before encoding paths", () => {
    expect(stableAnchorId("src\\core\\session.ts")).toBe("src-1b-core-1b-session-1a-ts");
  });
});

describe("session ids", () => {
  it("accepts safe lowercase af- session ids within the length limit", () => {
    const maxLengthId = `af-${"a".repeat(128)}`;
    expect(isSafeSessionId("af-20260613-123456-task")).toBe(true);
    expect(isSafeSessionId("af-0")).toBe(true);
    expect(isSafeSessionId(maxLengthId)).toBe(true);
    expect(() => assertSafeSessionId(maxLengthId)).not.toThrow();
  });

  it.each([
    ["path traversal", "../evil"],
    ["embedded traversal", "af-../evil"],
    ["forward slash", "af-a/b"],
    ["backslash", "af-a\\b"],
    ["dot", "."],
    ["uppercase", "af-ABC"],
    ["uppercase prefix", "AF-123"],
    ["empty string", ""],
    ["empty suffix", "af-"],
    ["leading hyphen suffix", "af--bad"],
    ["over length", `af-${"a".repeat(129)}`],
    ["null", null],
    ["undefined", undefined],
    ["number", 123],
    ["object", { id: "af-valid" }]
  ])("rejects unsafe session id: %s", (_label, candidate) => {
    expect(isSafeSessionId(candidate)).toBe(false);
    expect(() => assertSafeSessionId(candidate)).toThrow(
      "Unsafe AgentFlight session id in local session metadata."
    );
  });
});
