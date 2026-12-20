import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";
import {
  API_KEY_LAST_USED_THROTTLE_MS,
  API_KEY_LAST_USED_THROTTLE_SECONDS,
  authenticateApiKey,
  resetApiKeyLastUsedThrottleForTests,
} from "./api-key-auth";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  redisGet: vi.fn(),
  redisSet: vi.fn(),
  findUserById: vi.fn(),
}));

vi.mock("../db", () => ({
  query: mocks.query,
}));

vi.mock("../lib/config", () => ({
  config: {
    JWT_ISSUER: "brandblitz-api",
    JWT_AUDIENCE: "brandblitz-client",
  },
}));

vi.mock("../lib/redis", () => ({
  redis: {
    get: mocks.redisGet,
    set: mocks.redisSet,
  },
}));

vi.mock("../db/queries/users", () => ({
  findUserById: mocks.findUserById,
}));

function mockReq(overrides: Partial<Request> = {}): Request {
  return {
    method: "GET",
    baseUrl: "/api/v1/users",
    path: "/me/referrals/stats",
    headers: {},
    ...overrides,
  } as unknown as Request;
}

function mockRes(): Response {
  const res = {} as Record<string, unknown>;
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  return res as unknown as Response;
}

function makeKeyRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "key-1",
    user_id: "user-1",
    name: "Stats poller",
    key_prefix: "bb_live_",
    scopes: ["read:stats"],
    revoked_at: null,
    last_used_at: null,
    ...overrides,
  };
}

function updateCalls() {
  return mocks.query.mock.calls.filter(
    ([sql]) => typeof sql === "string" && sql.includes("UPDATE api_keys")
  );
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

describe("authenticateApiKey last_used_at throttling", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-20T12:00:00.000Z"));
    vi.clearAllMocks();
    resetApiKeyLastUsedThrottleForTests();

    mocks.findUserById.mockResolvedValue({
      id: "user-1",
      status: "active",
      suspended_at: null,
    });
    mocks.redisSet.mockResolvedValue("OK");
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("issues only one UPDATE for repeated requests within the 5-minute window and updates again after expiry", async () => {
    const keyRow = makeKeyRow();
    mocks.redisGet.mockResolvedValue(JSON.stringify(keyRow));
    mocks.query.mockResolvedValue({ rows: [] });

    for (let i = 0; i < 5; i++) {
      const req = mockReq();
      const res = mockRes();
      const next = vi.fn() as unknown as NextFunction;
      const handled = await authenticateApiKey("bb_secret_token", req, res, next);
      expect(handled).toBe(true);
      expect(next).toHaveBeenCalledTimes(1);
    }

    await flushMicrotasks();

    expect(updateCalls()).toHaveLength(1);
    expect(updateCalls()[0][1]).toEqual(["key-1", API_KEY_LAST_USED_THROTTLE_SECONDS]);
    expect(mocks.redisSet).toHaveBeenCalledWith(
      "apikey:last_used:key-1",
      "1",
      "EX",
      API_KEY_LAST_USED_THROTTLE_SECONDS,
      "NX"
    );

    // Still inside the 5-minute window -> no new UPDATE
    vi.advanceTimersByTime(API_KEY_LAST_USED_THROTTLE_MS - 1_000);
    await authenticateApiKey("bb_secret_token", mockReq(), mockRes(), vi.fn());
    await flushMicrotasks();
    expect(updateCalls()).toHaveLength(1);

    // Past the 5-minute window -> allowed to UPDATE again
    vi.advanceTimersByTime(2_000);
    await authenticateApiKey("bb_secret_token", mockReq(), mockRes(), vi.fn());
    await flushMicrotasks();
    expect(updateCalls()).toHaveLength(2);
  });

  it("skips DB UPDATE when another instance already holds the Redis debounce key", async () => {
    const keyRow = makeKeyRow();
    mocks.redisGet.mockResolvedValue(JSON.stringify(keyRow));
    mocks.redisSet.mockResolvedValue(null);
    mocks.query.mockResolvedValue({ rows: [] });

    const req = mockReq();
    const res = mockRes();
    const next = vi.fn();

    await authenticateApiKey("bb_secret_token", req, res, next);
    await flushMicrotasks();

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.user?.apiKeyId).toBe("key-1");
    expect(updateCalls()).toHaveLength(0);
  });

  it("skips DB UPDATE on a cold process when the DB row already has a fresh last_used_at", async () => {
    const recentLastUsed = new Date(Date.now() - 60_000).toISOString();
    mocks.redisGet.mockResolvedValue(null);
    mocks.query.mockResolvedValue({
      rows: [makeKeyRow({ last_used_at: recentLastUsed })],
    });

    const next = vi.fn();
    await authenticateApiKey("bb_secret_token", mockReq(), mockRes(), next);
    await flushMicrotasks();

    expect(next).toHaveBeenCalledTimes(1);
    expect(updateCalls()).toHaveLength(0);
  });

  it("stays non-blocking and succeeds even if the UPDATE query or Redis fails", async () => {
    const keyRow = makeKeyRow();
    mocks.redisGet.mockResolvedValue(JSON.stringify(keyRow));
    mocks.redisSet.mockRejectedValue(new Error("redis connection lost"));

    let rejectUpdate!: (err: Error) => void;
    const pendingUpdate = new Promise((_, reject) => {
      rejectUpdate = reject;
    });
    mocks.query.mockReturnValue(pendingUpdate);

    const req = mockReq();
    const res = mockRes();
    const next = vi.fn();

    // authenticateApiKey must complete immediately without waiting on the DB UPDATE
    const handled = await authenticateApiKey("bb_secret_token", req, res, next);
    expect(handled).toBe(true);
    expect(next).toHaveBeenCalledTimes(1);
    expect(req.user?.sub).toBe("user-1");

    await flushMicrotasks();
    expect(updateCalls()).toHaveLength(1);

    // Rejecting the background UPDATE must not throw or cause an unhandled rejection
    rejectUpdate(new Error("db write timeout"));
    await flushMicrotasks();

    // Subsequent request within the window still does not issue another UPDATE even with Redis down
    const next2 = vi.fn();
    await authenticateApiKey("bb_secret_token", mockReq(), mockRes(), next2);
    await flushMicrotasks();
    expect(next2).toHaveBeenCalledTimes(1);
    expect(updateCalls()).toHaveLength(1);
  });
});
