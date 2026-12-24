import { describe, expect, it } from "vitest";
import { validateLogo } from "./validate-logo";

describe("brand kit upload validation (#1809)", () => {
  const good = { size: 1024, type: "image/png", width: 400, height: 400 };

  it("accepts a valid logo", () => {
    expect(validateLogo(good)).toBeNull();
  });

  it("rejects oversized, non-image and small files", () => {
    expect(validateLogo({ ...good, size: 6 * 1024 * 1024 })).toContain("5MB");
    expect(validateLogo({ ...good, type: "application/pdf" })).toContain("image");
    expect(validateLogo({ ...good, width: 300 })).toContain("400");
  });
});
