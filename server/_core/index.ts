import "dotenv/config";
import express from "express";
import { createServer } from "http";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { registerAdOAuthRoutes } from "../adOAuth";
import { publicPlatformScript } from "./publicConfig";
import { appRouter } from "../routers";
import {
  ensureCheckoutStoreReady,
  listCheckoutOrders,
  markOrderDelivered,
  registerCheckoutHttpRoutes,
  restoreTransferredStatusFromCarrier,
  startGoogleSheetAutoSync,
} from "../checkout";
import { getServerPixelConfig } from "../persistentStore";
import { syncAllCarrierDeliveries } from "../carrierSync";
import { syncConfiguredAdPlatforms } from "../adPlatforms";
import { getFinanceStateSnapshot } from "../financeStore";
import { recordEcoTrackWebhookStatus } from "../ecotrackDelivery";
import { recordZrWebhookStatus } from "../zrExpressDelivery";
import { ensureVisitStoreReady, recordSiteVisit } from "../siteVisits";
import { createContext } from "./context";
import { serveStatic, setupVite } from "./vite";
import { publicTrackingScript } from "./siteTracking";

async function startServer() {
  const app = express();
  const server = createServer(app);
  // Configure body parser with larger size limit for file uploads
  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));
  app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
  app.get("/api/platform/config.js", (req, res) => {
    const hostHeader = String(req.headers["x-forwarded-host"] || req.headers.host || "");
    res.set("Cache-Control", "no-store").type("application/javascript").send(publicPlatformScript(process.env, hostHeader));
  });
  const sendLiveBootstrap = async (_req: express.Request, res: express.Response) => {
    await ensureCheckoutStoreReady().catch(() => {});
    res.set("Cache-Control", "no-store").type("application/javascript").send(publicTrackingScript(getServerPixelConfig()));
  };
  app.get("/api/tracking/bootstrap.js", sendLiveBootstrap);
  app.get(/^\/tracking\/bootstrap\.[a-f0-9]{16}\.js$/, sendLiveBootstrap);
  registerOAuthRoutes(app);
  registerAdOAuthRoutes(app);
  registerCheckoutHttpRoutes(app);
  app.post("/api/analytics/visit", async (req, res) => {
    try {
      const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      const xForwardedFor = req.headers["x-forwarded-for"];
      const ip =
        typeof xForwardedFor === "string"
          ? xForwardedFor.split(",")[0]?.trim()
          : Array.isArray(xForwardedFor)
          ? xForwardedFor[0]
          : req.socket?.remoteAddress;
      const rawSource = typeof body.source === "string" ? body.source : "direct";
      const source =
        rawSource === "facebook" || rawSource === "tiktok" || rawSource === "google" || rawSource === "direct" || rawSource === "other"
          ? rawSource
          : "direct";
      const result = await recordSiteVisit({
        productId: typeof body.productId === "string" ? body.productId.slice(0, 80) : undefined,
        productName: typeof body.productName === "string" ? body.productName.slice(0, 140) : undefined,
        slug: typeof body.slug === "string" ? body.slug.slice(0, 120) : undefined,
        path: typeof body.path === "string" ? body.path.slice(0, 200) : "/",
        source,
        visitorId: typeof body.visitorId === "string" ? body.visitorId.slice(0, 64) : undefined,
        heartbeat: body.heartbeat === true,
        ip,
        userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : undefined,
      });
      return res.status(202).json(result);
    } catch {
      return res.status(200).json({ recorded: false });
    }
  });
  app.get("/api/ecotrack/webhook", (_req, res) => {
    res.json({ ok: true, service: "ecotrack-webhook" });
  });
  app.post("/api/ecotrack/webhook", async (req, res) => {
    try {
      const payload = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      const result = await recordEcoTrackWebhookStatus(payload);
      if (result.ok && result.isDelivered) {
        const orders = await listCheckoutOrders();
        const target = result.orderId
          ? orders.find(o => o.id === result.orderId)
          : undefined;
        if (target && !target.returnReceived) {
          if (target.status !== "transferee") {
            await restoreTransferredStatusFromCarrier(target.dbId, {
              actorId: "webhook",
              actorName: "DHD / EcoTrack Webhook",
            });
          }
          if (!target.isDelivered) {
            await markOrderDelivered(
              target.dbId,
              true,
              {
                actorId: "webhook",
                actorName: "DHD / EcoTrack Webhook",
              },
              result.occurredAt
            );
          }
        }
      }
      return res.json(result);
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : "Webhook error" });
    }
  });
  app.get("/api/zrexpress/webhook", (_req, res) => {
    res.json({ ok: true, service: "zrexpress-webhook" });
  });
  app.post("/api/zrexpress/webhook", async (req, res) => {
    try {
      const payload = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      const result = await recordZrWebhookStatus(payload);
      if (result.ok && result.isDelivered) {
        const orders = await listCheckoutOrders();
        const target = result.orderId
          ? orders.find(o => o.id === result.orderId)
          : undefined;
        if (target && !target.returnReceived) {
          if (target.status !== "transferee") {
            await restoreTransferredStatusFromCarrier(target.dbId, {
              actorId: "webhook",
              actorName: "ZR Express Webhook",
            });
          }
          if (!target.isDelivered) {
            await markOrderDelivered(
              target.dbId,
              true,
              {
                actorId: "webhook",
                actorName: "ZR Express Webhook",
              },
              result.occurredAt
            );
          }
        }
      }
      return res.json(result);
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : "Webhook error" });
    }
  });
  // tRPC API (force no-store so live dashboard & visitor counts are never cached by mobile browsers/proxies)
  app.use(
    "/api/trpc",
    (_req, res, next) => {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      res.setHeader("Pragma", "no-cache");
      next();
    },
    createExpressMiddleware({
      router: appRouter,
      createContext,
    })
  );
  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const port = Number(process.env.PORT || "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
  server.on("error", error => { console.error("Server failed:", error.message); process.exit(1); });
  server.listen(port, "0.0.0.0", () => {
    console.log(`Server listening on port ${port}`);
    startGoogleSheetAutoSync();
    setTimeout(() => void ensureVisitStoreReady().catch(() => {}), 4_000).unref();
    const runCarrierAutoSync = async () => {
      try {
        await syncAllCarrierDeliveries({ includeEcom: true, includeEcoTrack: true, includeZrExpress: true });
      } catch {
        // Ignore background sync failure
      }
    };
    setTimeout(() => void runCarrierAutoSync(), 25_000).unref();
    setInterval(() => void runCarrierAutoSync(), 10 * 60 * 1000).unref();
    const runAdsAutoSync = async () => {
      try {
        const state = await getFinanceStateSnapshot();
        if (state.settings?.autoSyncAdsEnabled) {
          await syncConfiguredAdPlatforms({ platform: "all" });
        }
      } catch {
        // Ignore background ad API sync error
      }
    };
    setTimeout(() => void runAdsAutoSync(), 45_000).unref();
    setInterval(() => void runAdsAutoSync(), 2 * 60 * 60 * 1000).unref();
    if (process.env.NODE_ENV === "production") {
      const publicUrl = (process.env.RENDER_EXTERNAL_URL || "https://missensuelle.onrender.com").replace(/\/$/, "");
      setInterval(() => {
        fetch(`${publicUrl}/api/health`).catch(() => {});
      }, 10 * 60 * 1000).unref();
    }
  });
}

startServer().catch(error => { console.error(error); process.exit(1); });
