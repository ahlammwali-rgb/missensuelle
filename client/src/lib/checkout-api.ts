import type {
  CheckoutPayload,
  DiscardDraftInput,
  SaveDraftInput,
  SaveDraftResult,
  SubmitOrderResult,
} from "@shared/checkout";
import { readBrowserTrackingContext } from "./tracking";

export type CheckoutApiError = Error & { status?: number };

type CheckoutResponse = { error?: string };

let activeBrowserStore: { id?: string; slug?: string } = {};

export function setActiveBrowserStore(store: { id?: string; slug?: string } | null | undefined) {
  activeBrowserStore = store ? { id: store.id, slug: store.slug } : {};
}

export function getActiveBrowserStore(): { id?: string; slug?: string } {
  if (activeBrowserStore.id || activeBrowserStore.slug) return activeBrowserStore;
  if (typeof window !== "undefined") {
    const pathname = window.location.pathname || "/";
    const match = pathname.match(/^\/boutique\/([^/]+)/i);
    if (match?.[1]) {
      return { id: match[1].toLowerCase(), slug: match[1].toLowerCase() };
    }
  }
  return {};
}

function enrichCheckoutPayload(payload: CheckoutPayload): CheckoutPayload {
  const storeCtx = getActiveBrowserStore();
  const withStore: CheckoutPayload = {
    ...payload,
    ...(payload.storeId ? {} : storeCtx.id ? { storeId: storeCtx.id } : {}),
    ...(payload.storeSlug ? {} : storeCtx.slug ? { storeSlug: storeCtx.slug } : {}),
  };
  if (withStore.tracking) return withStore;
  return {
    ...withStore,
    tracking: readBrowserTrackingContext() as CheckoutPayload["tracking"],
  };
}

async function postJson<T>(path: string, body: unknown, keepalive = false): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      keepalive,
    });
  } catch {
    throw new Error("Connexion impossible. Vérifie ta connexion puis réessaie.");
  }

  let data: (T & CheckoutResponse) | null = null;
  try {
    data = (await response.json()) as T & CheckoutResponse;
  } catch {
    data = null;
  }
  if (!response.ok) {
    const error = new Error(data?.error || "Le serveur n'a pas pu traiter la demande.") as CheckoutApiError;
    error.status = response.status;
    throw error;
  }
  if (!data) throw new Error("Réponse serveur invalide. Réessaie dans un instant.");
  return data;
}

export function saveCheckoutDraft(input: SaveDraftInput, keepalive = false): Promise<SaveDraftResult> {
  return postJson<SaveDraftResult>(
    "/api/checkout/draft",
    { ...input, payload: enrichCheckoutPayload(input.payload) },
    keepalive,
  );
}

export function submitCheckoutOrder(token: string, payload: CheckoutPayload): Promise<SubmitOrderResult> {
  return postJson<SubmitOrderResult>(
    "/api/checkout/order",
    { token, payload: enrichCheckoutPayload(payload) },
  );
}

export function discardCheckoutDraft(input: DiscardDraftInput, keepalive = true): Promise<{ ok: true }> {
  return postJson<{ ok: true }>("/api/checkout/discard", input, keepalive);
}
