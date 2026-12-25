import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { BadRequestError } from "@stellar/stellar-sdk";
import { createError, errorHandler, redactPii } from "./error";

// ── Module mocks ─────────────────────────────────────────────────────────────
// vi.hoisted() creates variables that are safe to reference inside vi.mock
// factories (they run before the factories, avoiding the TDZ problem).
const { captureExceptionSyncMock, mockQuery, loggerMock } = vi.hoisted(() => ({
  captureExceptionSyncMock: vi.fn(),
  mockQuery: vi.fn(),
  loggerMock: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

vi.mock("../lib/config", () => ({
  config: { NODE_ENV: "production" },
}));

vi.mock("../db/index", () => ({
  query: mockQuery,
}));

// Prevent logger → config → process.exit chain when env vars are absent.
vi.mock("../lib/logger", () => ({
  logger: loggerMock,
}));

vi.mock("../lib/sentry", () => ({
  captureExceptionSync: captureExceptionSyncMock,
}));

function makeRequest(overrides: Record<string, unknown> = {}) {
  return {
    method: "POST",
    url: "/test",
    ...overrides,
  } as any;
}

function makeResponse() {
  const json = vi.fn().mockReturnThis();
  const status = vi.fn().mockReturnValue({ json });

  return {
    locals: { requestId: "req-test-123" },
    status,
    json,
  } as any;
}

describe("error middleware", () => {
  let originalEnv: string | undefined;

  beforeEach(() => {
    originalEnv = process.env.NODE_ENV;
    mockQuery.mockReset();
    loggerMock.error.mockReset();
    loggerMock.warn.mockReset();
    captureExceptionSyncMock.mockReset();
  });

  afterEach(() => {
    process.env.NODE_ENV = originalEnv;
    vi.restoreAllMocks();
  });

  it("createError produces an ApiError with the expected statusCode", () => {
    const error = createError("Not found", 404, "NOT_FOUND");

    expect(error).toBeInstanceOf(Error);
    expect(error.statusCode).toBe(404);
    expect(error.code).toBe("NOT_FOUND");
    expect(error.message).toBe("Not found");
  });

  it("returns 500 with Internal Server Error for unknown route errors in production", () => {
    process.env.NODE_ENV = "production";
    const req = makeRequest();
    const res = makeResponse();

    errorHandler(new Error("Boom"), req, res, vi.fn());

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      error: "Internal Server Error",
      requestId: "req-test-123",
    });
  });

  it("includes stack trace in development only", () => {
    const req = makeRequest();
    const res = makeResponse();
    const error = new Error("Crash");
    error.stack = "my-stack";

    process.env.NODE_ENV = "development";
    errorHandler(error, req, res, vi.fn());

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      error: "Internal Server Error",
      stack: "my-stack",
    });
  });

  it("strips stack trace in production responses", () => {
    process.env.NODE_ENV = "production";
    const req = makeRequest();
    const res = makeResponse();
    const error = new Error("Crash");
    error.stack = "my-stack";

    errorHandler(error, req, res, vi.fn());

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      error: "Internal Server Error",
      requestId: "req-test-123",
    });
  });

  it("strips database error details from production 5xx responses", () => {
    process.env.NODE_ENV = "production";
    const req = makeRequest();
    const res = makeResponse();
    const error = Object.assign(new Error("cannot connect to postgres server"), {
      code: "57P01",
      table: "users",
      column: "email",
      constraint: "users_email_key",
      stack: "db-stack",
    });

    errorHandler(error as any, req, res, vi.fn());

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      error: "Internal Server Error",
      requestId: "req-test-123",
    });
  });

  it("maps ZodError to 400 with field-level details", () => {
    process.env.NODE_ENV = "production";
    const req = makeRequest();
    const res = makeResponse();
    const schema = z.object({ email: z.string().email() });
    const parseResult = schema.safeParse({ email: 123 });

    expect(parseResult.success).toBe(false);
    if (parseResult.success) return;

    errorHandler(parseResult.error, req, res, vi.fn());

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        error: "Validation Error",
        details: expect.any(Array),
      })
    );
    const payload = res.json.mock.calls[0][0];
    expect(payload.details[0]).toMatchObject({
      path: ["email"],
      message: expect.any(String),
      code: expect.any(String),
    });
  });

  it("includes unrecognized_keys in ZodError 400 details for strict schemas", () => {
    process.env.NODE_ENV = "production";
    const req = makeRequest();
    const res = makeResponse();
    const schema = z.object({ name: z.string() }).strict();
    const parseResult = schema.safeParse({ name: "Brand", extraField: true });

    expect(parseResult.success).toBe(false);
    if (parseResult.success) return;

    errorHandler(parseResult.error, req, res, vi.fn());

    expect(res.status).toHaveBeenCalledWith(400);
    const payload = res.json.mock.calls[0][0];
    expect(payload.error).toBe("Validation Error");
    expect(payload.details[0]).toMatchObject({
      code: "unrecognized_keys",
      keys: ["extraField"],
    });
  });

  it("returns 401 with structured envelope for authentication errors without Sentry capture", () => {
    process.env.NODE_ENV = "production";
    const req = makeRequest();
    const res = makeResponse();
    const authErr = createError("Authentication required", 401, "UNAUTHORIZED");
    authErr.stack = "auth-stack-should-not-leak";

    errorHandler(authErr, req, res, vi.fn());

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({
      error: "Authentication required",
      code: "UNAUTHORIZED",
    });
    const payload = res.json.mock.calls[0][0];
    expect(payload.stack).toBeUndefined();
    expect(payload.requestId).toBeUndefined();
    expect(captureExceptionSyncMock).not.toHaveBeenCalled();
  });

  it("surfaces remainingMs and retryAfter hints on 4xx responses but hides them on production 5xx", () => {
    process.env.NODE_ENV = "production";

    const rateErr = createError("Too many attempts", 429, "RATE_LIMITED");
    rateErr.retryAfter = 30;
    rateErr.remainingMs = 29500;
    const res429 = makeResponse();
    errorHandler(rateErr, makeRequest(), res429, vi.fn());

    expect(res429.status).toHaveBeenCalledWith(429);
    expect(res429.json).toHaveBeenCalledWith({
      error: "Too many attempts",
      code: "RATE_LIMITED",
      retryAfter: 30,
      remainingMs: 29500,
    });

    const serverErr = createError("Upstream failure", 503, "UPSTREAM_DOWN");
    serverErr.retryAfter = 60;
    serverErr.remainingMs = 60000;
    const res503 = makeResponse();
    errorHandler(serverErr, makeRequest(), res503, vi.fn());

    expect(res503.status).toHaveBeenCalledWith(503);
    expect(res503.json).toHaveBeenCalledWith({
      error: "Internal Server Error",
      requestId: "req-test-123",
    });
  });

  it("maps Stellar BadRequestError to 400", () => {
    process.env.NODE_ENV = "production";
    const req = makeRequest();
    const res = makeResponse();
    const error = new BadRequestError("Stellar bad request", null as any);

    errorHandler(error as any, req, res, vi.fn());

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: "Stellar bad request" });
  });

  describe("PII redaction in error responses", () => {
    it("redacts emails, phone numbers, and Bearer credentials in 4xx error messages", () => {
      process.env.NODE_ENV = "production";
      const req = makeRequest();
      const res = makeResponse();
      const err = createError(
        "Session rejected for alice.user@example.com (+1 415-555-0199) using Bearer tok_test_placeholder_987",
        401,
        "SESSION_INVALID"
      );

      errorHandler(err, req, res, vi.fn());

      expect(res.status).toHaveBeenCalledWith(401);
      const payload = res.json.mock.calls[0][0];
      expect(payload.code).toBe("SESSION_INVALID");
      expect(payload.error).not.toContain("alice.user@example.com");
      expect(payload.error).not.toContain("+1 415-555-0199");
      expect(payload.error).not.toContain("tok_test_placeholder_987");
      expect(payload.error).toContain("[REDACTED_EMAIL]");
      expect(payload.error).toContain("[REDACTED_PHONE]");
      expect(payload.error).toContain("Bearer [REDACTED]");
    });

    it("never leaks PII embedded in unexpected 500 or database error messages", () => {
      process.env.NODE_ENV = "production";
      const req = makeRequest();
      const res = makeResponse();
      const unexpected = new Error(
        "Query failed for email=secret.person@example.org phone=+44 20 7946 0958"
      );

      errorHandler(unexpected, req, res, vi.fn());

      expect(res.status).toHaveBeenCalledWith(500);
      const serialized = JSON.stringify(res.json.mock.calls[0][0]);
      expect(serialized).not.toContain("secret.person@example.org");
      expect(serialized).not.toContain("7946 0958");
      expect(res.json).toHaveBeenCalledWith({
        error: "Internal Server Error",
        requestId: "req-test-123",
      });
    });

    it("redactPii helper preserves non-PII messages unchanged", () => {
      expect(redactPii("Validation Error")).toBe("Validation Error");
      expect(redactPii("Invalid email alice@example.com")).toBe("Invalid email [REDACTED_EMAIL]");
    });
  });

  describe("Session abandonment on request error", () => {
    it("marks attached warmup/active game session as abandoned best-effort", () => {
      process.env.NODE_ENV = "production";
      mockQuery.mockResolvedValueOnce({ rowCount: 1 });
      const req = makeRequest({ session: { id: "sess-abc-123" } });
      const res = makeResponse();

      errorHandler(new Error("Route crashed"), req, res, vi.fn());

      expect(mockQuery).toHaveBeenCalledOnce();
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining("UPDATE game_sessions"),
        ["sess-abc-123"]
      );
      expect(res.status).toHaveBeenCalledWith(500);
    });

    it("logs a warning and still sends the error response when session update rejects", async () => {
      process.env.NODE_ENV = "production";
      mockQuery.mockRejectedValueOnce(new Error("db write unavailable"));
      const req = makeRequest({ session: { id: "sess-fail-999" } });
      const res = makeResponse();

      errorHandler(createError("Unauthorized", 401, "UNAUTHORIZED"), req, res, vi.fn());
      await Promise.resolve();

      expect(res.status).toHaveBeenCalledWith(401);
      expect(loggerMock.warn).toHaveBeenCalledWith(
        "Failed to mark session as abandoned after error handler",
        expect.objectContaining({
          sessionId: "sess-fail-999",
          error: "db write unavailable",
        })
      );
    });
  });

  describe("Database constraint validation (FK, unique, check, error shapes)", () => {
    it("maps FK constraint violation (23503) to 409 Conflict with structured JSON body", () => {
      process.env.NODE_ENV = "production";
      const req = makeRequest();
      const res = makeResponse();
      const fkError = Object.assign(
        new Error(
          'insert or update on table "challenges" violates foreign key constraint "challenges_brand_id_fkey"'
        ),
        {
          code: "23503",
          detail: 'Key (brand_id)=(999999) is not present in table "brands".',
          table: "challenges",
          constraint: "challenges_brand_id_fkey",
        }
      );

      errorHandler(fkError as any, req, res, vi.fn());

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith({
        error: "Foreign key constraint violation",
        code: "23503",
      });
      const responsePayload = res.json.mock.calls[0][0];
      expect(responsePayload.detail).toBeUndefined();
      expect(responsePayload.constraint).toBeUndefined();
      expect(responsePayload.table).toBeUndefined();
    });

    it("maps duplicate unique constraint (23505) to 409 Conflict with error.code identifying conflict", () => {
      process.env.NODE_ENV = "production";
      const req = makeRequest();
      const res = makeResponse();
      const uniqueError = Object.assign(
        new Error('duplicate key value violates unique constraint "users_email_key"'),
        {
          code: "23505",
          detail: "Key (email)=(duplicate@example.com) already exists.",
          table: "users",
          constraint: "users_email_key",
        }
      );

      errorHandler(uniqueError as any, req, res, vi.fn());

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith({
        error: "Resource already exists",
        code: "23505",
      });
      const responsePayload = res.json.mock.calls[0][0];
      expect(responsePayload.detail).toBeUndefined();
      expect(responsePayload.constraint).toBeUndefined();
    });

    it("maps check constraint violation (23514) to 400-level error, not 500", () => {
      process.env.NODE_ENV = "production";
      const req = makeRequest();
      const res = makeResponse();
      const checkError = Object.assign(
        new Error(
          'new row for table "challenges" violates check constraint "challenges_prize_pool_check"'
        ),
        {
          code: "23514",
          detail: "Failing row contains (negative_amount).",
          table: "challenges",
          constraint: "challenges_prize_pool_check",
        }
      );

      errorHandler(checkError as any, req, res, vi.fn());

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: "Check constraint violation",
        code: "23514",
      });
      expect(res.status).not.toHaveBeenCalledWith(500);
    });

    it("ensures error middleware does not leak raw PostgreSQL error details to the client", () => {
      process.env.NODE_ENV = "production";
      const req = makeRequest();
      const res = makeResponse();
      const pgError = Object.assign(
        new Error("pg internal: Key (email)=(test@example.com) already exists"),
        {
          code: "23505",
          detail: "Key (email)=(test@example.com) already exists. Schema: public, Table: users.",
          schema: "public",
          table: "users",
          column: "email",
          constraint: "users_email_key",
          hint: "Check email address uniqueness",
        }
      );

      errorHandler(pgError as any, req, res, vi.fn());

      const payload = res.json.mock.calls[0][0];
      expect(payload).not.toHaveProperty("detail");
      expect(payload).not.toHaveProperty("schema");
      expect(payload).not.toHaveProperty("table");
      expect(payload).not.toHaveProperty("column");
      expect(payload).not.toHaveProperty("constraint");
      expect(payload).not.toHaveProperty("hint");
      expect(payload.error).toBe("Resource already exists");
    });

    it("ensures non-constraint DB errors (e.g. connection timeout) return generic 500 response", () => {
      process.env.NODE_ENV = "production";
      const req = makeRequest();
      const res = makeResponse();
      const connectionError = Object.assign(new Error("connection timeout after 5000ms"), {
        code: "08006",
        routine: "connect_timeout",
      });

      errorHandler(connectionError as any, req, res, vi.fn());

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        error: "Internal Server Error",
        requestId: "req-test-123",
      });
    });
  });
});

// ── Sentry reporting ─────────────────────────────────────────────────────────
describe("Sentry reporting in errorHandler", () => {
  let originalEnv: string | undefined;

  beforeEach(() => {
    originalEnv = process.env.NODE_ENV;
    captureExceptionSyncMock.mockReset();
  });

  afterEach(() => {
    process.env.NODE_ENV = originalEnv;
    vi.restoreAllMocks();
  });

  it("calls captureExceptionSync for 5xx errors", () => {
    process.env.NODE_ENV = "production";
    const req = makeRequest();
    const res = makeResponse();
    const error = new Error("Database exploded");

    errorHandler(error, req, res, vi.fn());

    expect(captureExceptionSyncMock).toHaveBeenCalledOnce();
    expect(captureExceptionSyncMock).toHaveBeenCalledWith(error, { method: "POST", url: "/test" });
  });

  it("does NOT call captureExceptionSync for 4xx client errors", () => {
    process.env.NODE_ENV = "production";
    const req = makeRequest();
    const res = makeResponse();
    const error = createError("Bad input", 400, "BAD_INPUT");

    errorHandler(error, req, res, vi.fn());

    expect(captureExceptionSyncMock).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it("does NOT call captureExceptionSync for ZodError (400)", () => {
    process.env.NODE_ENV = "production";
    const req = makeRequest();
    const res = makeResponse();
    const schema = z.object({ n: z.number() });
    const result = schema.safeParse({ n: "oops" });
    if (result.success) return;

    errorHandler(result.error, req, res, vi.fn());

    expect(captureExceptionSyncMock).not.toHaveBeenCalled();
  });

  it("calls captureExceptionSync in development for 5xx errors", () => {
    process.env.NODE_ENV = "development";
    const req = makeRequest();
    const res = makeResponse();
    const error = new Error("dev crash");

    errorHandler(error, req, res, vi.fn());

    expect(captureExceptionSyncMock).toHaveBeenCalledOnce();
    expect(captureExceptionSyncMock).toHaveBeenCalledWith(error, { method: "POST", url: "/test" });
  });
});
