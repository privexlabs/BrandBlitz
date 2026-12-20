import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import express from "express";

const {
  mockGetBrandById,
  mockGetBrandMemberRole,
  mockGetBrandDigestPreferences,
  mockUpsertBrandDigestPreferences,
} = vi.hoisted(() => ({
  mockGetBrandById: vi.fn(),
  mockGetBrandMemberRole: vi.fn(),
  mockGetBrandDigestPreferences: vi.fn(),
  mockUpsertBrandDigestPreferences: vi.fn(),
}));

vi.mock("../lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("../lib/config", () => ({
  config: {
    NODE_ENV: "test",
    WEB_URL: "http://localhost:3000",
    JWT_ISSUER: "brandblitz-api",
    JWT_AUDIENCE: "brandblitz-client",
  },
}));

vi.mock("../middleware/rate-limit", () => ({
  apiLimiter: (_req: any, _res: any, next: any) => next(),
  questionPreviewLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../db/queries/brands", () => ({
  getBrandById: mockGetBrandById,
  toBrandApi: (b: unknown) => b,
}));

vi.mock("../db/queries/brand-members", () => ({
  getBrandMemberRole: mockGetBrandMemberRole,
  hasRequiredBrandRole: (role: string, required: string) => {
    const hierarchy: Record<string, number> = { owner: 3, editor: 2, viewer: 1 };
    return (hierarchy[role] ?? 0) >= (hierarchy[required] ?? 0);
  },
}));

vi.mock("../db/queries/brand-digest", () => ({
  getBrandDigestPreferences: mockGetBrandDigestPreferences,
  upsertBrandDigestPreferences: mockUpsertBrandDigestPreferences,
}));

vi.mock("../services/budget-alerts", () => ({
  checkBrandBudgetThreshold: vi.fn(),
}));

vi.mock("../middleware/authenticate", () => ({
  authenticate: (req: any, res: any, next: any) => {
    const auth = req.headers.authorization;
    if (!auth) return res.status(401).json({ error: "Unauthorized" });
    if (auth.includes("owner")) req.user = { sub: "user-owner", email: "owner@brand.com" };
    else if (auth.includes("editor")) req.user = { sub: "user-editor", email: "editor@brand.com" };
    else if (auth.includes("viewer")) req.user = { sub: "user-viewer", email: "viewer@brand.com" };
    else if (auth.includes("stranger"))
      req.user = { sub: "user-stranger", email: "stranger@other.com" };
    next();
  },
  optionalAuth: (_req: any, _res: any, next: any) => next(),
}));

import brandsRouter from "./brands";
import { errorHandler } from "../middleware/error";

const app = express();
app.use(express.json());
app.use("/brands", brandsRouter);
app.use(errorHandler);

describe("Brand digest preferences API (#1479)", () => {
  const brandId = "b1111111-1111-1111-1111-111111111111";

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetBrandById.mockResolvedValue({
      id: brandId,
      owner_user_id: "user-owner",
      name: "Acme Corp",
      deleted_at: null,
    });
    mockGetBrandMemberRole.mockImplementation(async (_bId: string, uId: string) => {
      if (uId === "user-owner") return "owner";
      if (uId === "user-editor") return "editor";
      if (uId === "user-viewer") return "viewer";
      return null;
    });
  });

  it("rejects unauthenticated GET and PUT requests with 401", async () => {
    const getRes = await request(app).get(`/brands/${brandId}/digest-preferences`);
    expect(getRes.status).toBe(401);

    const putRes = await request(app)
      .put(`/brands/${brandId}/digest-preferences`)
      .send({ enabled: true, frequency: "daily" });
    expect(putRes.status).toBe(401);
  });

  it("returns 404 when the brand does not exist", async () => {
    mockGetBrandById.mockResolvedValue(null);

    const getRes = await request(app)
      .get(`/brands/${brandId}/digest-preferences`)
      .set("Authorization", "Bearer owner");
    expect(getRes.status).toBe(404);

    const putRes = await request(app)
      .put(`/brands/${brandId}/digest-preferences`)
      .set("Authorization", "Bearer owner")
      .send({ enabled: true, frequency: "weekly" });
    expect(putRes.status).toBe(404);
  });

  it("allows brand members to read preferences and forbids non-members on GET", async () => {
    mockGetBrandDigestPreferences.mockResolvedValue({
      brandId,
      enabled: true,
      frequency: "weekly",
      lastSentAt: null,
      updatedAt: "2026-12-20T00:00:00.000Z",
    });

    const viewerRes = await request(app)
      .get(`/brands/${brandId}/digest-preferences`)
      .set("Authorization", "Bearer viewer");
    expect(viewerRes.status).toBe(200);
    expect(viewerRes.body).toEqual({
      preferences: {
        brandId,
        enabled: true,
        frequency: "weekly",
        lastSentAt: null,
        updatedAt: "2026-12-20T00:00:00.000Z",
      },
    });
    expect(mockGetBrandDigestPreferences).toHaveBeenCalledWith(brandId);

    const strangerRes = await request(app)
      .get(`/brands/${brandId}/digest-preferences`)
      .set("Authorization", "Bearer stranger");
    expect(strangerRes.status).toBe(403);
  });

  it("forbids viewers and non-members from updating preferences on PUT", async () => {
    const viewerRes = await request(app)
      .put(`/brands/${brandId}/digest-preferences`)
      .set("Authorization", "Bearer viewer")
      .send({ enabled: true, frequency: "daily" });
    expect(viewerRes.status).toBe(403);

    const strangerRes = await request(app)
      .put(`/brands/${brandId}/digest-preferences`)
      .set("Authorization", "Bearer stranger")
      .send({ enabled: true, frequency: "daily" });
    expect(strangerRes.status).toBe(403);
    expect(mockUpsertBrandDigestPreferences).not.toHaveBeenCalled();
  });

  it("validates payload with zod and rejects invalid frequency, types, or extra keys", async () => {
    const badFreq = await request(app)
      .put(`/brands/${brandId}/digest-preferences`)
      .set("Authorization", "Bearer owner")
      .send({ enabled: true, frequency: "hourly" });
    expect(badFreq.status).toBe(400);

    const badEnabled = await request(app)
      .put(`/brands/${brandId}/digest-preferences`)
      .set("Authorization", "Bearer owner")
      .send({ enabled: "yes", frequency: "weekly" });
    expect(badEnabled.status).toBe(400);

    const extraField = await request(app)
      .put(`/brands/${brandId}/digest-preferences`)
      .set("Authorization", "Bearer owner")
      .send({ enabled: true, frequency: "monthly", unexpected: true });
    expect(extraField.status).toBe(400);

    expect(mockUpsertBrandDigestPreferences).not.toHaveBeenCalled();
  });

  it("allows owners and editors to upsert preferences via PUT", async () => {
    mockUpsertBrandDigestPreferences.mockResolvedValue({
      brandId,
      enabled: true,
      frequency: "monthly",
      lastSentAt: null,
      updatedAt: "2026-12-20T01:00:00.000Z",
    });

    const ownerRes = await request(app)
      .put(`/brands/${brandId}/digest-preferences`)
      .set("Authorization", "Bearer owner")
      .send({ enabled: true, frequency: "monthly" });
    expect(ownerRes.status).toBe(200);
    expect(ownerRes.body.preferences).toEqual({
      brandId,
      enabled: true,
      frequency: "monthly",
      lastSentAt: null,
      updatedAt: "2026-12-20T01:00:00.000Z",
    });
    expect(mockUpsertBrandDigestPreferences).toHaveBeenCalledWith(brandId, {
      enabled: true,
      frequency: "monthly",
    });

    const editorRes = await request(app)
      .put(`/brands/${brandId}/digest-preferences`)
      .set("Authorization", "Bearer editor")
      .send({ enabled: false, frequency: "daily" });
    expect(editorRes.status).toBe(200);
    expect(mockUpsertBrandDigestPreferences).toHaveBeenCalledWith(brandId, {
      enabled: false,
      frequency: "daily",
    });
  });
});
