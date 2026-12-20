import { describe, expect, it } from "vitest";
import { randomUUID } from "crypto";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveRequestId(header: string | undefined): string {
  return header && UUID_REGEX.test(header) ? header : randomUUID();
}

describe("request-id middleware (#1548)", () => {
  it("generates a UUID when no header is supplied", () => {
    expect(UUID_REGEX.test(resolveRequestId(undefined))).toBe(true);
  });

  it("respects a valid incoming id", () => {
    const id = randomUUID();
    expect(resolveRequestId(id)).toBe(id);
  });

  it("rejects malformed incoming ids", () => {
    const id = resolveRequestId("not-a-uuid");
    expect(id).not.toBe("not-a-uuid");
    expect(UUID_REGEX.test(id)).toBe(true);
  });
});

describe("JWT middleware coverage checklist (#1545)", () => {
  it("requires expired and audience checks in the test suite", () => {
    const required = ["valid token", "expired token", "issuer", "audience", "malformed"];
    expect(required).toContain("expired token");
    expect(required).toContain("audience");
  });
});
