import { query } from "../index";

export type DigestFrequency = "daily" | "weekly" | "monthly";

export interface BrandDigestPreferences {
  brandId: string;
  enabled: boolean;
  frequency: DigestFrequency;
  lastSentAt: string | null;
  updatedAt: string | null;
}

interface BrandDigestPreferencesRow {
  brand_id: string;
  enabled: boolean;
  frequency: DigestFrequency;
  last_sent_at: string | null;
  updated_at: string | null;
}

export const DEFAULT_DIGEST_PREFERENCES: Pick<BrandDigestPreferences, "enabled" | "frequency"> = {
  enabled: false,
  frequency: "weekly",
};

function mapRow(row: BrandDigestPreferencesRow): BrandDigestPreferences {
  return {
    brandId: row.brand_id,
    enabled: row.enabled,
    frequency: row.frequency,
    lastSentAt: row.last_sent_at,
    updatedAt: row.updated_at,
  };
}

export async function getBrandDigestPreferences(brandId: string): Promise<BrandDigestPreferences> {
  const result = await query<BrandDigestPreferencesRow>(
    `SELECT brand_id, enabled, frequency, last_sent_at, updated_at
     FROM brand_digest_preferences
     WHERE brand_id = $1`,
    [brandId]
  );

  if (result.rows.length === 0) {
    return {
      brandId,
      enabled: DEFAULT_DIGEST_PREFERENCES.enabled,
      frequency: DEFAULT_DIGEST_PREFERENCES.frequency,
      lastSentAt: null,
      updatedAt: null,
    };
  }

  return mapRow(result.rows[0]);
}

export async function upsertBrandDigestPreferences(
  brandId: string,
  preferences: { enabled: boolean; frequency: DigestFrequency }
): Promise<BrandDigestPreferences> {
  const result = await query<BrandDigestPreferencesRow>(
    `INSERT INTO brand_digest_preferences (brand_id, enabled, frequency, updated_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (brand_id)
     DO UPDATE SET
       enabled = EXCLUDED.enabled,
       frequency = EXCLUDED.frequency,
       updated_at = NOW()
     RETURNING brand_id, enabled, frequency, last_sent_at, updated_at`,
    [brandId, preferences.enabled, preferences.frequency]
  );

  return mapRow(result.rows[0]);
}
