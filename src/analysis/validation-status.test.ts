import { describe, expect, it } from "vitest";
import { sessionPass } from "../tools/test-fixtures.js";
import { validationResultSchema } from "../usecases/journey-schema.js";

// §8 fixes the pure stored-result contract. Derived statuses are observed through
// the public responses because §2 does not name a validation-status.ts export.
describe("stored inputs to validation status", () => {
  const saved = { ...sessionPass, by: "agent", at: "2027-01-02T00:00:00Z" };

  it.each([
    { id: "use_case:answer/open", result: "pass", spec: "0123456789ab" },
    { id: "use_case:answer#guest/open", result: "fail", spec: "0123456789ab-fedcba987654" },
    { id: "use_case:answer/wait", result: "blocked", spec: "fedcba987654" },
  ])("keeps $result for $id", (entry) => {
    const value = {
      ...saved,
      ...entry,
      note: "Check seats",
      capture: "outside:42",
      app_version: "2",
    };
    expect(validationResultSchema.parse(value)).toEqual(value);
  });

  it.each(["open", "stale", "partial"])(
    "never persists derived status %s as a result",
    (result) => {
      expect(validationResultSchema.safeParse({ ...saved, result }).success).toBe(false);
    },
  );

  it.each([
    "use_case:answer",
    "use_case:answer/branch:full",
    "journey:reader/request",
    "stage:respond",
  ])("requires a step ref, rejecting %s", (id) => {
    expect(validationResultSchema.safeParse({ ...saved, id }).success).toBe(false);
  });

  it.each([
    "0123456789a",
    "0123456789abc",
    "0123456789AB",
    "0123456789ab-",
    "0123456789ab-123456789abc-abcdefabcdef",
  ])("rejects a malformed fingerprint %s", (spec) => {
    expect(validationResultSchema.safeParse({ ...saved, spec }).success).toBe(false);
  });
});
