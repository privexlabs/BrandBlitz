import { describe, expect, it, vi, beforeEach } from "vitest";

const { mockQuery, mockLogger } = vi.hoisted(() => ({
  mockQuery: vi.fn(),
  mockLogger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("../db", () => ({
  query: mockQuery,
}));

vi.mock("../db/index", () => ({
  query: mockQuery,
}));

vi.mock("../lib/logger", () => ({
  logger: mockLogger,
}));

import {
  getBrandActiveEscrowBalanceUsdc,
  checkBrandBudgetThreshold,
  checkAllBrandsBudgetThresholds,
} from "./budget-alerts";

describe("Spend Budget Alerts Service (#1003, #1528)", () => {
  const brandId = "brand-123";

  beforeEach(() => {
    mockQuery.mockReset();
    mockLogger.info.mockReset();
    mockLogger.warn.mockReset();
    mockLogger.error.mockReset();
  });

  describe("getBrandActiveEscrowBalanceUsdc", () => {
    it("sums pool amount of active challenges in USDC", async () => {
      // 100 USDC = 1,000,000,000 stroops
      mockQuery.mockResolvedValueOnce({
        rows: [{ total_stroops: "1000000000" }],
      });

      const balance = await getBrandActiveEscrowBalanceUsdc(brandId);
      expect(balance).toBe(100);
    });

    it("handles fractional stroop amounts accurately", async () => {
      // 49.75 USDC = 497,500,000 stroops
      mockQuery.mockResolvedValueOnce({
        rows: [{ total_stroops: "497500000" }],
      });

      const balance = await getBrandActiveEscrowBalanceUsdc(brandId);
      expect(balance).toBeCloseTo(49.75, 6);
    });

    it("returns 0 if no active challenges or null total_stroops", async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });
      expect(await getBrandActiveEscrowBalanceUsdc(brandId)).toBe(0);

      mockQuery.mockResolvedValueOnce({ rows: [{ total_stroops: "" }] });
      expect(await getBrandActiveEscrowBalanceUsdc(brandId)).toBe(0);
    });
  });

  describe("checkBrandBudgetThreshold", () => {
    it("returns null if brand does not exist or is soft-deleted", async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      const result = await checkBrandBudgetThreshold(brandId);
      expect(result).toBeNull();
      expect(mockQuery).toHaveBeenCalledTimes(1);
    });

    it("returns null if brand has no budget threshold set", async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [
          {
            id: brandId,
            name: "Acme",
            owner_user_id: "user-owner",
            budget_threshold: null,
            budget_alert_sent: false,
          },
        ],
      });

      const result = await checkBrandBudgetThreshold(brandId);
      expect(result).toBeNull();
    });

    it("returns null if budget_threshold is NaN or negative without querying balance", async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [
          {
            id: brandId,
            name: "Acme",
            owner_user_id: "user-owner",
            budget_threshold: "not-a-number",
            budget_alert_sent: false,
          },
        ],
      });
      expect(await checkBrandBudgetThreshold(brandId)).toBeNull();

      mockQuery.mockResolvedValueOnce({
        rows: [
          {
            id: brandId,
            name: "Acme",
            owner_user_id: "user-owner",
            budget_threshold: "-25.00",
            budget_alert_sent: false,
          },
        ],
      });
      expect(await checkBrandBudgetThreshold(brandId)).toBeNull();
      expect(mockQuery).toHaveBeenCalledTimes(2);
    });

    it("does not trigger alert when balance equals exact threshold boundary", async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [
          {
            id: brandId,
            name: "Acme",
            owner_user_id: "user-owner",
            budget_threshold: "50.00",
            budget_alert_sent: false,
          },
        ],
      });
      // Exactly 50 USDC = 500,000,000 stroops
      mockQuery.mockResolvedValueOnce({
        rows: [{ total_stroops: "500000000" }],
      });

      const result = await checkBrandBudgetThreshold(brandId);
      expect(result).toEqual({
        brandId,
        brandName: "Acme",
        budgetThreshold: 50,
        currentEscrowBalanceUsdc: 50,
        alertTriggered: false,
        alreadySent: false,
      });
      // Should not write unnecessary FALSE reset when already false
      expect(mockQuery).toHaveBeenCalledTimes(2);
    });

    it("resets budget_alert_sent = FALSE on budget top-up / new period and re-alerts on next crossing", async () => {
      // Period 1 recovery: balance topped up to 100 USDC (>= 50 threshold) while budget_alert_sent was TRUE
      mockQuery.mockResolvedValueOnce({
        rows: [
          {
            id: brandId,
            name: "Acme",
            owner_user_id: "user-owner",
            budget_threshold: "50.00",
            budget_alert_sent: true,
          },
        ],
      });
      mockQuery.mockResolvedValueOnce({
        rows: [{ total_stroops: "1000000000" }],
      });
      mockQuery.mockResolvedValueOnce({ rowCount: 1 });

      const resetResult = await checkBrandBudgetThreshold(brandId);
      expect(resetResult?.alertTriggered).toBe(false);
      expect(resetResult?.alreadySent).toBe(false);
      expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining("budget_alert_sent = FALSE"), [
        brandId,
      ]);

      // Period 2 spend drop: balance drops to 15 USDC (< 50 threshold) after reset -> fires fresh alert
      mockQuery.mockResolvedValueOnce({
        rows: [
          {
            id: brandId,
            name: "Acme",
            owner_user_id: "user-owner",
            budget_threshold: "50.00",
            budget_alert_sent: false,
          },
        ],
      });
      mockQuery.mockResolvedValueOnce({
        rows: [{ total_stroops: "150000000" }],
      });
      mockQuery.mockResolvedValueOnce({ rows: [{ id: "notif-period-2" }] });
      mockQuery.mockResolvedValueOnce({ rowCount: 1 });

      const secondAlert = await checkBrandBudgetThreshold(brandId);
      expect(secondAlert?.alertTriggered).toBe(true);
      expect(secondAlert?.notificationId).toBe("notif-period-2");
    });

    it("triggers alert and dispatches in-app budget_alert notification channel with metadata", async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [
          {
            id: brandId,
            name: "Acme",
            owner_user_id: "user-owner",
            budget_threshold: "100.00",
            budget_alert_sent: false,
          },
        ],
      });
      // 25 USDC = 250,000,000 stroops
      mockQuery.mockResolvedValueOnce({
        rows: [{ total_stroops: "250000000" }],
      });
      mockQuery.mockResolvedValueOnce({ rows: [{ id: "notif-1" }] });
      mockQuery.mockResolvedValueOnce({ rowCount: 1 });

      const result = await checkBrandBudgetThreshold(brandId);
      expect(result).toEqual({
        brandId,
        brandName: "Acme",
        budgetThreshold: 100,
        currentEscrowBalanceUsdc: 25,
        alertTriggered: true,
        alreadySent: false,
        notificationId: "notif-1",
      });

      // Verify notification channel (`budget_alert`), owner routing, formatted amounts, and metadata JSON
      const insertCall = mockQuery.mock.calls.find(([sql]) =>
        String(sql).includes("INSERT INTO brand_notifications")
      );
      expect(insertCall).toBeDefined();
      expect(String(insertCall?.[0])).toContain("'budget_alert'");
      const params = insertCall?.[1] as [string, string, string, string, string];
      expect(params[0]).toBe(brandId);
      expect(params[1]).toBe("user-owner");
      expect(params[2]).toBe("Budget Alert: Low Escrow Balance for Acme");
      expect(params[3]).toContain("$25.00 USDC");
      expect(params[3]).toContain("$100.00 USDC");

      const metadata = JSON.parse(params[4]);
      expect(metadata).toMatchObject({
        brandId,
        balanceUsdc: 25,
        threshold: 100,
      });
      expect(typeof metadata.timestamp).toBe("string");

      expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining("budget_alert_sent = TRUE"), [
        brandId,
      ]);
      expect(mockLogger.warn).toHaveBeenCalledOnce();
    });

    it("enforces alert cooldown to prevent duplicate spam when balance stays below threshold", async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [
          {
            id: brandId,
            name: "Acme",
            owner_user_id: "user-owner",
            budget_threshold: "100.00",
            budget_alert_sent: true,
          },
        ],
      });
      mockQuery.mockResolvedValueOnce({
        rows: [{ total_stroops: "200000000" }],
      });

      const result = await checkBrandBudgetThreshold(brandId);
      expect(result?.alertTriggered).toBe(false);
      expect(result?.alreadySent).toBe(true);
      expect(mockQuery).not.toHaveBeenCalledWith(
        expect.stringContaining("INSERT INTO brand_notifications"),
        expect.anything()
      );
      expect(mockLogger.warn).not.toHaveBeenCalled();
    });
  });

  describe("checkAllBrandsBudgetThresholds", () => {
    it("iterates all configured brands and isolates per-brand errors without aborting the batch", async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [{ id: "b-fail" }, { id: "b-ok" }],
      });

      // b-fail throws a DB error
      mockQuery.mockRejectedValueOnce(new Error("transient connection reset"));

      // b-ok triggers an alert cleanly
      mockQuery.mockResolvedValueOnce({
        rows: [
          {
            id: "b-ok",
            name: "Acme OK",
            owner_user_id: "user-ok",
            budget_threshold: "50.00",
            budget_alert_sent: false,
          },
        ],
      });
      mockQuery.mockResolvedValueOnce({
        rows: [{ total_stroops: "100000000" }],
      });
      mockQuery.mockResolvedValueOnce({ rows: [{ id: "notif-b-ok" }] });
      mockQuery.mockResolvedValueOnce({ rowCount: 1 });

      const results = await checkAllBrandsBudgetThresholds();
      expect(results).toHaveLength(1);
      expect(results[0]?.brandId).toBe("b-ok");
      expect(results[0]?.alertTriggered).toBe(true);
      expect(mockLogger.error).toHaveBeenCalledWith(
        "[budget-alerts] Error checking budget threshold for brand b-fail",
        expect.objectContaining({ error: expect.any(Error) })
      );
    });
  });
});
