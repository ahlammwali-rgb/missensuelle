import { describe, expect, it } from "vitest";
import {
  ADMIN_RESUME_TTL_MS,
  clearAdminResumeState,
  clearOrderModalDraft,
  loadAdminResumeState,
  loadOrderModalDraft,
  normalizeTelNumber,
  saveAdminResumeState,
  saveOrderModalDraft,
} from "@/lib/admin-resume";

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

describe("admin-resume helpers", () => {
  it("normalizes phone numbers cleanly for tel: links", () => {
    expect(normalizeTelNumber("0551 23-45 (67).89")).toBe("055123456789");
    expect(normalizeTelNumber(" +213 770 12 34 56 ")).toBe("+213770123456");
  });

  it("persists and restores confirmateur workspace and open order state", () => {
    const storage = createMemoryStorage();
    const t0 = 1_700_000_000_000;

    saveAdminResumeState(
      {
        section: "dashboard",
        activeStatus: "ne_repond_pas",
        activeStoreFilter: "friendz",
        period: "Aujourd'hui",
        query: "Nabila",
        selectedOrderId: "MS-9912",
        visibleLimit: 120,
        scrollY: 1450,
      },
      t0,
      storage
    );

    const loaded = loadAdminResumeState(t0 + 60_000, storage);
    expect(loaded).toMatchObject({
      section: "dashboard",
      activeStatus: "ne_repond_pas",
      activeStoreFilter: "friendz",
      period: "Aujourd'hui",
      query: "Nabila",
      selectedOrderId: "MS-9912",
      visibleLimit: 120,
      scrollY: 1450,
    });
  });

  it("expires resume state after TTL and clears on logout", () => {
    const storage = createMemoryStorage();
    const t0 = 1_700_000_000_000;

    saveAdminResumeState({ selectedOrderId: "MS-100", section: "dashboard" }, t0, storage);
    expect(loadAdminResumeState(t0 + ADMIN_RESUME_TTL_MS + 1, storage)).toBeNull();

    saveAdminResumeState({ selectedOrderId: "MS-101", section: "dashboard" }, t0, storage);
    clearAdminResumeState(storage);
    expect(loadAdminResumeState(t0 + 1000, storage)).toBeNull();
  });

  it("persists and clears OrderModal drafts across app restarts", () => {
    const storage = createMemoryStorage();
    const t0 = 1_700_000_000_000;

    saveOrderModalDraft(
      "MS-555",
      {
        customer: "Amira",
        phone: "0550112233",
        productId: "p-008",
        productName: "Doudoune",
        quantity: 1,
        hasSecondProduct: false,
        secondProductId: "",
        secondProductName: "",
        secondQuantity: 1,
        crossSellDiscount: 0,
        total: 6900,
        delivery: "home",
        wilaya: "Alger",
        commune: "Hydra",
        customCommuneMode: false,
        address: "Rue des Frères",
        note: "Appeler après 17h",
      },
      t0,
      storage
    );

    const draft = loadOrderModalDraft("MS-555", t0 + 5_000, storage);
    expect(draft?.note).toBe("Appeler après 17h");
    expect(draft?.wilaya).toBe("Alger");

    clearOrderModalDraft("MS-555", storage);
    expect(loadOrderModalDraft("MS-555", t0 + 6_000, storage)).toBeNull();
  });
});
