import { describe, expect, it } from "vitest";
import { redact } from "./redact";

describe("PII redaction (#1824)", () => {
  it("masks every sensitive field", () => {
    const input = {
      email: "a@b.com",
      phone: "+1234567890",
      phone_hash: "hash",
      apiToken: "secret",
      Authorization: "Bearer abc",
      memo: "deposit note",
      stellar_address: "GABC",
      safe: "keep",
    };
    const out = redact(input) as Record<string, unknown>;
    for (const key of ["email", "phone", "phone_hash", "apiToken", "Authorization", "memo", "stellar_address"]) {
      expect(out[key]).toBe("[REDACTED]");
    }
    expect(out.safe).toBe("keep");
  });

  it("masks emails and bearer tokens inside strings", () => {
    expect(redact("user foo@bar.com sent Bearer xyz")).toContain("[REDACTED_EMAIL]");
    expect(redact("Bearer xyz")).toContain("[REDACTED_TOKEN]");
  });
});
