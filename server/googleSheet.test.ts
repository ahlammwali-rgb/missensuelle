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

  it("prefers TikTok Lead ID over UTM, allows returning customers after 48h, and blocks same-product duplicates within 48h", async () => {
    const csv = [
      "nom,numero,produit,variant,quntiter,wilaya,comun,prix,UTM,TikTok Lead ID",
      "Nabila,+213 551 23 45 67,EXTENTION,NOIR,1,Alger,Hydra,4500,,7704791835415429999",
      "Amira,+213 661 99 88 77,EXTENTION,NOIR,1,Oran,Oran,4500,,7704791835415428888",
      "Sara,+213 552 00 11 22,EXTENTION,NOIR,1,Alger,Kouba,4500,,7704791835415427777",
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
        productId: "p-005",
        product: "EXTENTION",
        quantity: 1,
        total: 4500,
        delivery: "home",
        wilaya: "Alger",
        commune: "Hydra",
        address: "",
        note: "",
        status: "livree",
      },
      {
        dbId: 2,
        id: "MS-RECENT-1",
        createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
        customer: "Sara",
        phone: "0552001122",
        productId: "p-005",
        product: "EXTENTION",
        quantity: 1,
        total: 4500,
        delivery: "home",
        wilaya: "Alger",
        commune: "Kouba",
        address: "",
        note: "",
        status: "nouvelle",
      },
    ];
    let nextId = 3;
    const saveStore = vi.fn();

    const first = await importGoogleSheetToOrders(
      memoryOrders,
      saveStore,
      () => nextId++,
      "https://docs.google.com/spreadsheets/d/1hgk4KXFcJNwS9Nr9AV9NwEHXbtu2lfzUrhIESyPdWlU/edit#gid=123",
      true
    );

    // Nabila (>72h ago) and Amira (new) are imported; Sara (same product <48h) is skipped
    expect(first.added).toBe(2);
    expect(first.skipped).toBe(1);
    expect(memoryOrders.some(o => o.id === "MS-TT-5415429999")).toBe(true);
    expect(memoryOrders.some(o => o.id === "MS-TT-5415428888" && o.phone === "0661998877")).toBe(true);
    expect(saveStore).toHaveBeenCalledTimes(1);
  });

  it("removes duplicate newer MS-GS/MS-TT imports within 48h while keeping older returning customer orders", () => {
    const now = Date.now();
    const orders: CheckoutOrder[] = [
      {
        dbId: 3,
        id: "MS-GS-61-2174",
        createdAt: new Date(now - 60 * 60 * 1000).toISOString(),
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
        dbId: 2,
        id: "MS-OLD-2174",
        createdAt: new Date(now - 10 * 60 * 60 * 1000).toISOString(),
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
      {
        dbId: 1,
        id: "MS-TT-RETURNING",
        createdAt: new Date(now - 10 * 60 * 1000).toISOString(),
        customer: "Cliente Returning",
        phone: "0661112233",
        productId: "p-005",
        product: "EXTENTION × 1",
        quantity: 1,
        total: 4500,
        delivery: "home",
        wilaya: "الجزائر",
        commune: "الجزائر",
        address: "",
        note: "",
        status: "nouvelle",
      },
      {
        dbId: 0,
        id: "MS-OLD-MONTH",
        createdAt: new Date(now - 10 * 24 * 60 * 60 * 1000).toISOString(),
        customer: "Cliente Returning Old",
        phone: "0661112233",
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
    expect(orders.some(o => o.id === "MS-GS-61-2174")).toBe(false);
    expect(orders.some(o => o.id === "MS-TT-RETURNING")).toBe(true);
    expect(orders.some(o => o.id === "MS-OLD-2174")).toBe(true);
  });
});
