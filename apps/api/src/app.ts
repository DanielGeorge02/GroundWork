import express from "express";
import helmet from "helmet";
import { checkOrigin } from "./auth/auth.js";
import { config } from "./config.js";
import { errorHandler, HttpError } from "./lib/http.js";
import { authRouter } from "./routes/auth.js";
import { chatRouter } from "./routes/chat.js";
import { documentsRouter } from "./routes/documents.js";

export function createApp(opts: { rateLimit?: boolean } = {}) {
  const rl = { rateLimit: opts.rateLimit ?? config.NODE_ENV !== "test" };
  const app = express();
  // Locally the web app proxies /api from the same machine ("loopback"); when hosted,
  // TRUST_PROXY says how many proxy hops sit in front of us, so req.ip is the real client.
  app.set("trust proxy", config.TRUST_PROXY);
  app.disable("x-powered-by");
  app.use(helmet({ crossOriginResourcePolicy: { policy: "same-origin" } }));
  app.use(express.json({ limit: "200kb" }));
  app.use(checkOrigin(config.CORS_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean)));
  app.use((_req, res, next) => {
    // Responses contain private document content: never cache them in shared caches.
    res.setHeader("Cache-Control", "private, no-store");
    next();
  });

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });
  app.use(authRouter(rl));
  app.use(documentsRouter(rl));
  app.use(chatRouter(rl));
  app.use((_req, _res, next) => next(new HttpError(404, "Not found.", "not_found")));
  app.use(errorHandler);
  return app;
}
