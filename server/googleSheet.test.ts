import { afterEach, describe, expect, it, vi } from "vitest";
import type { CheckoutOrder } from "@shared/checkout";
import {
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

  it("prefers TikTok Lead ID over UTM and imports returning customers without duplicating on re-sync", async () => {
    const csv = [
      "nom,numero,produit,variant,quntiter,wilaya,comun,prix,UTM,TikTok Lead ID",
      "Nabila,+213 551 23 45 67,EXTENTION,NOIR,1,Alger,Hydra,4500,,7704791835415429999",
    ].join("\n");

    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(csv, { status: 200, headers: { "Content-Type": "text/csv" } })
    );

    // Existing older order (>48h ago) for the same phone number on a different product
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

    expect(first.added).toBe(1);
    expect(memoryOrders[0].id).toBe("MS-TT-5415429999");
    expect(memoryOrders[0].productId).toBe("p-005");
    expect(saveStore).toHaveBeenCalledTimes(1);

    // Re-syncing immediately must skip the already-imported order
    const second = await importGoogleSheetToOrders(
      memoryOrders,
      saveStore,
      () => nextId++,
      "https://docs.google.com/spreadsheets/d/1hgk4KXFcJNwS9Nr9AV9NwEHXbtu2lfzUrhIESyPdWlU/edit#gid=123",
      true
    );
    expect(second.added).toBe(0);
    expect(second.skipped).toBe(1);
  });
});
