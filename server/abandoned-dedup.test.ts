import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { deduplicateAbandonedCheckouts, normalizeClientPhoneKey } from "@shared/abandoned-dedup";
import { convertAbandonedToOrder, listAbandonedCheckouts, listCheckoutOrders, saveCheckoutDraft, submitCheckoutOrder } from "./checkout";
import type { AbandonedCheckout } from "@shared/checkout";

describe("abandoned orders client-info anti-duplicate rules", () => {
  it("normalizes Algerian phone formats into one canonical client key", () => {
    expect(normalizeClientPhoneKey("0551 23-45.67")).toBe("0551234567");
    expect(normalizeClientPhoneKey("+213 551 23 45 67")).toBe("0551234567");
    expect(normalizeClientPhoneKey("00213551234567")).toBe("0551234567");
  });

  it("deduplicates abandoned list by normalized client phone and merges missing fields", () => {
    const older: AbandonedCheckout = {
      id: 1,
      createdAt: "2026-12-12T10:00:00.000Z",
      updatedAt: "2026-12-12T10:05:00.000Z",
      customer: "Nabila Benali",
      phone: "+213 551 23 45 67",
      product: "Doudoune",
      quantity: 1,
      total: 6900,
      wilaya: "Alger",
      commune: "Hydra",
      address: "Rue Principale",
      note: "Appeler le soir",
      color: "Noir",
      size: "M",
      delivery: "home",
      activity: "abandoned",
      recoveryStatus: "called",
    };
    const newer: AbandonedCheckout = {
      ...older,
      id: 2,
      createdAt: "2026-12-12T11:00:00.000Z",
      updatedAt: "2026-12-12T11:02:00.000Z",
      customer: "",
      phone: "0551234567",
      wilaya: "Alger",
      commune: "",
      address: "",
      note: "",
      recoveryStatus: "new",
    };

    const deduped = deduplicateAbandonedCheckouts([older, newer]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0].id).toBe(2);
    expect(deduped[0].customer).toBe("Nabila Benali");
    expect(deduped[0].commune).toBe("Hydra");
    expect(deduped[0].address).toBe("Rue Principale");
    expect(deduped[0].note).toBe("Appeler le soir");
    expect(deduped[0].recoveryStatus).toBe("called");
  });

  it("merges multi-token abandoned drafts for the same phone and hides them after real order submission", async () => {
    const uniqueSuffix = String(Date.now()).slice(-7);
    const phoneA = `055${uniqueSuffix}`;
    const phoneB = `+21355${uniqueSuffix}`;
    const token1 = randomUUID();
    const token2 = randomUUID();
    const token3 = randomUUID();

    await saveCheckoutDraft({
      token: token1,
      revision: 1,
      consent: true,
      payload: {
        source: "product",
        customer: "Salima Test",
        phone: phoneA,
        wilaya: "Alger",
        commune: "Bab Ezzouar",
        address: "Cité 1",
        delivery: "home",
        note: "Premier essai",
        items: [{ productId: "p-008", quantity: 1, color: "Noir", size: "M" }],
      },
    });

    await saveCheckoutDraft({
      token: token2,
      revision: 1,
      consent: true,
      payload: {
        source: "product",
        customer: "",
        phone: phoneB,
        wilaya: "Alger",
        commune: "",
        address: "",
        delivery: "home",
        note: "",
        items: [{ productId: "p-008", quantity: 1, color: "Noir", size: "M" }],
      },
    });

    const listBeforeSubmit = await listAbandonedCheckouts();
    const matchesBefore = listBeforeSubmit.filter(
      item => normalizeClientPhoneKey(item.phone) === normalizeClientPhoneKey(phoneA)
    );
    expect(matchesBefore).toHaveLength(1);
    expect(matchesBefore[0].customer).toBe("Salima Test");
    expect(matchesBefore[0].commune).toBe("Bab Ezzouar");

    await submitCheckoutOrder({
      token: token3,
      consent: true,
      payload: {
        source: "product",
        customer: "Salima Test",
        phone: phoneA,
        wilaya: "Alger",
        commune: "Bab Ezzouar",
        address: "Cité 1",
        delivery: "home",
        note: "",
        items: [{ productId: "p-008", quantity: 1, color: "Noir", size: "M" }],
      },
    });

    const listAfterSubmit = await listAbandonedCheckouts();
    const matchesAfter = listAfterSubmit.filter(
      item => normalizeClientPhoneKey(item.phone) === normalizeClientPhoneKey(phoneA)
    );
    expect(matchesAfter).toHaveLength(0);
  });

  it("exposes Meta and TikTok attribution channel on abandoned checkouts", async () => {
    const suffix = String(Date.now()).slice(-6);
    const metaPhone = `0559${suffix}`;
    const tiktokPhone = `0669${suffix}`;

    await saveCheckoutDraft({
      token: randomUUID(),
      revision: 1,
      consent: true,
      payload: {
        source: "product",
        customer: "Meta Client",
        phone: metaPhone,
        wilaya: "Alger",
        commune: "Hydra",
        address: "",
        delivery: "home",
        note: "",
        items: [{ productId: "p-008", quantity: 1 }],
        tracking: { fbclid: "IwAR123meta", utmSource: "facebook" },
      },
    });

    await saveCheckoutDraft({
      token: randomUUID(),
      revision: 1,
      consent: true,
      payload: {
        source: "product",
        customer: "TikTok Client",
        phone: tiktokPhone,
        wilaya: "Oran",
        commune: "Oran",
        address: "",
        delivery: "home",
        note: "",
        items: [{ productId: "p-008", quantity: 1 }],
        tracking: { ttclid: "tt123456", utmSource: "tiktok" },
      },
    });

    const list = await listAbandonedCheckouts();
    const metaItem = list.find(i => normalizeClientPhoneKey(i.phone) === metaPhone);
    const tiktokItem = list.find(i => normalizeClientPhoneKey(i.phone) === tiktokPhone);
    expect(metaItem?.attribution?.channel).toBe("facebook");
    expect(tiktokItem?.attribution?.channel).toBe("tiktok");

    if (tiktokItem) {
      const converted = await convertAbandonedToOrder(tiktokItem.id);
      const orders = await listCheckoutOrders();
      const created = orders.find(o => o.id === converted.orderNumber);
      expect(created?.attribution?.channel).toBe("tiktok");
    }
  });
});
