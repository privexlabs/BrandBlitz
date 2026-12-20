import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_DIGEST_PREFERENCES,
  getBrandDigestPreferences,
  upsertBrandDigestPreferences,
} from "./brand-digest";

const { mockQuery } = vi.hoisted(() => ({
  mockQuery: vi.fn(),
}));

vi.mock("../index", () => ({
  query: mockQuery,
}));

describe("brand-digest DB queries", () => {
  const brandId = "b1111111-1111-1111-1111-111111111111";

  beforeEach(() => {
    mockQuery.mockReset();
  });

  it("returns default disabled/weekly preferences when no row exists", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });

    const prefs = await getBrandDigestPreferences(brandId);

    expect(prefs).toEqual({
      brandId,
      enabled: DEFAULT_DIGEST_PREFERENCES.enabled,
      frequency: DEFAULT_DIGEST_PREFERENCES.frequency,
      lastSentAt: null,
      updatedAt: null,
    });
  });

  it("maps an existing database row into BrandDigestPreferences", async () => {
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          brand_id: brandId,
          enabled: true,
          frequency: "daily",
          last_sent_at: "2026-12-19T12:00:00.000Z",
          updated_at: "2026-12-20T00:00:00.000Z",
        },
      ],
    });

    const prefs = await getBrandDigestPreferences(brandId);

    expect(prefs).toEqual({
      brandId,
      enabled: true,
      frequency: "daily",
      lastSentAt: "2026-12-19T12:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
    });
  });

  it("upserts preferences with ON CONFLICT (brand_id) DO UPDATE", async () => {
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          brand_id: brandId,
          enabled: true,
          frequency: "monthly",
          last_sent_at: null,
          updated_at: "2026-12-20T01:00:00.000Z",
        },
      ],
    });

    const prefs = await upsertBrandDigestPreferences(brandId, {
      enabled: true,
      frequency: "monthly",
    });

    expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining("ON CONFLICT (brand_id)"), [
      brandId,
      true,
      "monthly",
    ]);
    expect(prefs).toEqual({
      brandId,
      enabled: true,
      frequency: "monthly",
      lastSentAt: null,
      updatedAt: "2026-12-20T01:00:00.000Z",
    });
  });
});
