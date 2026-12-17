import { afterEach, describe, expect, it, vi } from "vitest";
import type { CheckoutOrder } from "@shared/checkout";
import {
  deduplicateGoogleSheetImports,
  extractSpreadsheetGid,
  extractSpreadsheetId,
  importGoogleSheetToOrders,
} from "./googleSheet";

describe("googleSheet import rules", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("extracts spreadsheet ID and tab gid from Google Sheet URLs", () => {
    const urlDefault = "https://docs.google.com/spreadsheets/d/1hgk4KXFcJNwS9Nr9AV9NwEHXbtu2lfzUrhIESyPdWlU/edit?usp=sharing";
    const urlTab = "https://docs.google.com/spreadsheets/d/1hgk4KXFcJNwS9Nr9AV9NwEHXbtu2lfzUrhIESyPdWlU/edit#gid=1948273645";

    expect(extractSpreadsheetId(urlDefault)).toBe("1hgk4KXFcJNwS9Nr9AV9NwEHXbtu2lfzUrhIESyPdWlU");
    expect(extractSpreadsheetGid(urlDefault)).toBe("0");
    expect(extractSpreadsheetGid(urlTab)).toBe("1948273645");
  });

  it("prefers TikTok Lead ID over UTM and enforces strict existingPhones anti-duplicate rule", async () => {
    const csv = [
      "nom,numero,produit,variant,quntiter,wilaya,comun,prix,UTM,TikTok Lead ID",
      "Nabila,+213 551 23 45 67,EXTENTION,NOIR,1,Alger,Hydra,4500,,7704791835415429999",
      "Amira,+213 661 99 88 77,EXTENTION,NOIR,1,Oran,Oran,4500,,7704791835415428888",
    ].join("\n");

    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(csv, { status: 200, headers: { "Content-Type": "text/csv" } })
    );

    const memoryOrders: CheckoutOrder[] = [
      {
        dbId: 1,
        id: "MS-OLD-1",
        createdAt: new Date(Date.now() - 72 * 60 * 60 * 1000).toISOString(),
        customer: "Nabila",
        phone: "0551234567",
        productId: "p-008",
        product: "Doudoune",
        quantity: 1,
        total: 6900,
        delivery: "home",
        wilaya: "Alger",
        commune: "Hydra",
        address: "",
        note: "",
        status: "livree",
      },
    ];
    let nextId = 2;
    const saveStore = vi.fn();

    const first = await importGoogleSheetToOrders(
      memoryOrders,
      saveStore,
      () => nextId++,
      "https://docs.google.com/spreadsheets/d/1hgk4KXFcJNwS9Nr9AV9NwEHXbtu2lfzUrhIESyPdWlU/edit#gid=123",
      true
    );

    // Nabila is blocked by existingPhones; Amira is imported with TikTok Lead ID
    expect(first.added).toBe(1);
    expect(first.skipped).toBe(1);
    expect(memoryOrders[0].id).toBe("MS-TT-5415428888");
    expect(memoryOrders[0].phone).toBe("0661998877");
    expect(saveStore).toHaveBeenCalledTimes(1);
  });

  it("removes duplicate newer MS-GS/MS-TT imports while keeping the original order", () => {
    const orders: CheckoutOrder[] = [
      {
        dbId: 2,
        id: "MS-GS-61-2174",
        createdAt: "2026-12-13T19:38:00.000Z",
        customer: "Cliente Dup",
        phone: "0542462174",
        productId: "p-005",
        product: "EXTENTION × 1",
        quantity: 1,
        total: 0,
        delivery: "home",
        wilaya: "الجزائر",
        commune: "الجزائر",
        address: "",
        note: "",
        status: "nouvelle",
      },
      {
        dbId: 1,
        id: "MS-OLD-2174",
        createdAt: "2026-12-01T10:00:00.000Z",
        customer: "Cliente Orig",
        phone: "+213 542 46 21 74",
        productId: "p-005",
        product: "EXTENTION × 1",
        quantity: 1,
        total: 4500,
        delivery: "home",
        wilaya: "الجزائر",
        commune: "الجزائر",
        address: "",
        note: "",
        status: "livree",
      },
    ];

    const res = deduplicateGoogleSheetImports(orders);
    expect(res.removed).toBe(1);
    expect(orders).toHaveLength(1);
    expect(orders[0].id).toBe("MS-OLD-2174");
  });
});
