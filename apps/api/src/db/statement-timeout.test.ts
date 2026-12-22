import { describe, expect, it } from "vitest";
import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL;
const describeIntegration = databaseUrl ? describe : describe.skip;

describeIntegration("database statement timeout", () => {
  it("kills queries that exceed the configured statement timeout", async () => {
    const pool = new Pool({
      connectionString: databaseUrl,
      options: "-c statement_timeout=30000",
    });

    try {
      const err = await pool.query("SELECT pg_sleep(31)").then(
        () => null,
        (error: unknown) => error as Error & { code?: string }
      );

      expect(err).toBeTruthy();
      expect(err?.message.toLowerCase()).toMatch(/statement timeout|canceling statement/);
      expect(err?.code).toBe("57014");
    } finally {
      await pool.end();
    }
  });
});
