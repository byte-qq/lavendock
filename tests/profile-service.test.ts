import { describe, expect, test } from "bun:test";
import { buildAccountIdentity } from "../profile-service.js";

describe("Codex account status", () => {
  test("keeps only the account type and plan", () => {
    const response = {
      account: { type: "chatgpt", planType: " plus ", email: "private@example.test", displayName: "Private Name" },
    };
    expect(buildAccountIdentity(response)).toEqual({ type: "chatgpt", planType: "plus" });
  });

  test("handles other login modes and absent accounts", () => {
    expect(buildAccountIdentity({ account: { type: "apiKey" } })).toEqual({ type: "apiKey", planType: null });
    expect(buildAccountIdentity({ account: { type: "amazonBedrock" } })).toEqual({ type: "amazonBedrock", planType: null });
    expect(buildAccountIdentity({ account: null })).toEqual({ type: "unknown", planType: null });
    expect(buildAccountIdentity({ account: { type: "unrecognized", planType: " " } })).toEqual({ type: "unknown", planType: null });
  });

  test("bounds plan names from upstream", () => {
    expect(buildAccountIdentity({ account: { planType: "p".repeat(100) } }).planType).toHaveLength(64);
  });
});
