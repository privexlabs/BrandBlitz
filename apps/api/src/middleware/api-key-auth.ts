import type { Request, Response, NextFunction } from "express";
import crypto from "node:crypto";
import { query } from "../db";
import { config } from "../lib/config";
import { redis } from "../lib/redis";
import { findUserById } from "../db/queries/users";
import { scopesAllowPath, requiredScopeFor } from "./api-key-scopes";

export const API_KEY_LAST_USED_THROTTLE_SECONDS = 300;
export const API_KEY_LAST_USED_THROTTLE_MS = API_KEY_LAST_USED_THROTTLE_SECONDS * 1000;
const MAX_LOCAL_LAST_USED_CACHE_ENTRIES = 10_000;

const localLastUsedTouch = new Map<string, number>();

export function resetApiKeyLastUsedThrottleForTests(): void {
  localLastUsedTouch.clear();
}

function recordLocalLastUsedTouch(keyId: string, timestampMs: number): void {
  if (
    !localLastUsedTouch.has(keyId) &&
    localLastUsedTouch.size >= MAX_LOCAL_LAST_USED_CACHE_ENTRIES
  ) {
    const oldestKey = localLastUsedTouch.keys().next().value;
    if (oldestKey !== undefined) {
      localLastUsedTouch.delete(oldestKey);
    }
  }
  localLastUsedTouch.set(keyId, timestampMs);
}

function isWithinThrottleWindow(timestampMs: number, nowMs: number): boolean {
  return Number.isFinite(timestampMs) && nowMs - timestampMs < API_KEY_LAST_USED_THROTTLE_MS;
}

/**
 * Throttled, non-blocking, failure-tolerant update of `api_keys.last_used_at`.
 * Skips redundant DB writes when the key was already touched within the 5-minute window
 * (checked via in-process cache, row `last_used_at`, Redis NX TTL debounce, and a
 * conditional SQL WHERE guard).
 */
function touchApiKeyLastUsed(keyRow: Pick<ApiKeyRow, "id" | "last_used_at">): void {
  const nowMs = Date.now();

  const lastLocalTouch = localLastUsedTouch.get(keyRow.id);
  if (lastLocalTouch !== undefined && isWithinThrottleWindow(lastLocalTouch, nowMs)) {
    return;
  }

  if (keyRow.last_used_at) {
    const rowLastUsedMs = Date.parse(keyRow.last_used_at);
    if (isWithinThrottleWindow(rowLastUsedMs, nowMs)) {
      recordLocalLastUsedTouch(keyRow.id, rowLastUsedMs);
      return;
    }
  }

  // Record optimistically so concurrent requests in the same process do not pile up UPDATEs.
  recordLocalLastUsedTouch(keyRow.id, nowMs);

  const throttleKey = `apikey:last_used:${keyRow.id}`;
  void (async () => {
    let acquired = true;
    try {
      const result = await redis.set(
        throttleKey,
        "1",
        "EX",
        API_KEY_LAST_USED_THROTTLE_SECONDS,
        "NX"
      );
      acquired = result === "OK";
    } catch {
      // Redis unavailable: fall back to local cache + conditional SQL guard.
      acquired = true;
    }

    if (!acquired) {
      return;
    }

    await query(
      `UPDATE api_keys
       SET last_used_at = NOW()
       WHERE id = $1
         AND (last_used_at IS NULL OR last_used_at < NOW() - ($2 * INTERVAL '1 second'))`,
      [keyRow.id, API_KEY_LAST_USED_THROTTLE_SECONDS]
    );
  })().catch(() => null);
}

export interface ApiKeyRow {
  id: string;
  user_id: string;
  name: string;
  key_prefix: string;
  scopes: string[];
  revoked_at: string | null;
  last_used_at?: string | null;
}

export function extractApiKey(req: Request): string | null {
  const customHeader = req.headers["x-api-key"];
  if (typeof customHeader === "string" && customHeader.trim()) {
    return customHeader.trim();
  }
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith("Bearer bb_")) {
    return authHeader.slice(7).trim();
  }
  return null;
}

export interface AuthenticateApiKeyOptions {
  /**
   * Optional-auth routes: a key whose scopes do not cover the route is treated
   * as anonymous (returns false) instead of being rejected with 403.
   */
  optional?: boolean;
}

export async function authenticateApiKey(
  apiKey: string,
  req: Request,
  res: Response,
  next: NextFunction,
  options: AuthenticateApiKeyOptions = {}
): Promise<boolean> {
  // Enforce read-only access (GET, HEAD, OPTIONS only)
  if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS") {
    res.status(403).json({
      error: "Personal API keys are restricted to read-only endpoints",
      code: "API_KEY_READ_ONLY",
    });
    return true;
  }

  const hash = crypto.createHash("sha256").update(apiKey).digest("hex");
  const cacheKey = `apikey:hash:${hash}`;
  let cached = await redis.get(cacheKey).catch(() => null);

  let keyRow: ApiKeyRow | null = null;
  if (cached) {
    try {
      keyRow = JSON.parse(cached);
    } catch {
      keyRow = null;
    }
  }

  if (!keyRow) {
    const result = await query<ApiKeyRow>(
      `SELECT id, user_id, name, key_prefix, scopes, revoked_at, last_used_at
       FROM api_keys
       WHERE key_hash = $1 AND revoked_at IS NULL`,
      [hash]
    );
    if (result.rows.length === 0) {
      res.status(401).json({ error: "Invalid or revoked API key", code: "INVALID_API_KEY" });
      return true;
    }
    keyRow = result.rows[0];
    await redis.set(cacheKey, JSON.stringify(keyRow), "EX", 300).catch(() => null);
  }

  // The owner must still be an active account. This runs on every request, so a
  // cached key row can never outlive a suspension or deletion (#1481).
  const owner = await findUserById(keyRow.user_id);
  if (!owner) {
    if (options.optional) return false;
    res.status(401).json({
      error: "API key owner no longer exists",
      code: "INVALID_API_KEY",
    });
    return true;
  }
  if (owner.status === "suspended" || owner.suspended_at) {
    if (options.optional) return false;
    res.status(403).json({
      error: "Your account has been suspended. Please contact support for assistance.",
      code: "ACCOUNT_SUSPENDED",
    });
    return true;
  }

  // Scopes: a key only reaches the routes its scopes cover (#1480).
  const path = `${req.baseUrl ?? ""}${req.path}`;
  if (!scopesAllowPath(keyRow.scopes, path)) {
    if (options.optional) return false;
    res.status(403).json({
      error: "API key scope does not allow this endpoint",
      code: "INSUFFICIENT_SCOPE",
      requiredScope: requiredScopeFor(path),
    });
    return true;
  }

  // Update last_used_at asynchronously (throttled to at most once per 5 minutes)
  touchApiKeyLastUsed(keyRow);

  // Set req.user
  req.user = {
    sub: keyRow.user_id,
    email: "",
    role: "user",
    iss: config.JWT_ISSUER,
    aud: config.JWT_AUDIENCE,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
    isApiKey: true,
    apiKeyId: keyRow.id,
  };

  next();
  return true;
}
