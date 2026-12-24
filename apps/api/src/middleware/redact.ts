/** #1824: redacts sensitive fields from logs and error responses. */
const SENSITIVE = [
  "email",
  "phone",
  "phone_hash",
  "apiToken",
  "Authorization",
  "memo",
  "stellar_address",
] as const;

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_RE = /\b\+?\d[\d\s-]{7,}\b/g;

export function redact(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return value
      .replace(EMAIL_RE, "[REDACTED_EMAIL]")
      .replace(PHONE_RE, "[REDACTED_PHONE]")
      .replace(/(Bearer\s+)\S+/gi, "$1[REDACTED_TOKEN]");
  }
  if (Array.isArray(value)) return value.map(redact);
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) {
      out[key] = (SENSITIVE as readonly string[]).includes(key) ? "[REDACTED]" : redact(nested);
    }
    return out;
  }
  return value;
}
