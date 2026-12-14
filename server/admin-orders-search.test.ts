import { describe, expect, it } from "vitest";
import { matchesOrderSearch, normalizeSearchPhone } from "@/lib/admin-orders";

describe("admin order phone & text search", () => {
  it("normalizes Algerian phone formats for search", () => {
    expect(normalizeSearchPhone("+213 551 23 45 67")).toBe("0551234567");
    expect(normalizeSearchPhone("00213551234567")).toBe("0551234567");
    expect(normalizeSearchPhone("0551-23.45 67")).toBe("0551234567");
  });

  it("matches orders regardless of phone spacing, dashes, +213 prefix, or trailing spaces", () => {
    const orderLocal = {
      id: "MS-1001",
      customer: "Amira Benali",
      phone: "0551234567",
      wilaya: "Alger",
      commune: "Hydra",
      product: "Doudoune",
    };
    const orderIntl = {
      id: "MS-1002",
      customer: "Nabila",
      phone: "+213 662 98 76 54",
      wilaya: "Oran",
      commune: "Oran",
      product: "Extensions",
    };

    expect(matchesOrderSearch(orderLocal, "0551 23 45 67 ")).toBe(true);
    expect(matchesOrderSearch(orderLocal, "+213551234567")).toBe(true);
    expect(matchesOrderSearch(orderLocal, "551234567")).toBe(true);
    expect(matchesOrderSearch(orderLocal, "4567")).toBe(true);
    expect(matchesOrderSearch(orderIntl, "0662987654")).toBe(true);
    expect(matchesOrderSearch(orderIntl, "0662 98 76 54")).toBe(true);
    expect(matchesOrderSearch(orderIntl, "662987")).toBe(true);
    expect(matchesOrderSearch(orderIntl, "0770112233")).toBe(false);
    expect(matchesOrderSearch(orderIntl, "ZR-TRK-9988", "ZR-TRK-9988")).toBe(true);
  });
});
