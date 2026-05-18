import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import session from "express-session";
import router from "./routes/index.js";
import { logger } from "./lib/logger.js";
import { initBotManager } from "./lib/botManager.js";

const app: Express = express();

// Trust the first hop (Replit's reverse proxy) so req.secure is correct
// and session cookies with secure:true are actually sent in production.
app.set("trust proxy", 1);

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);

const allowedOrigins = process.env.REPLIT_DOMAINS
  ? process.env.REPLIT_DOMAINS.split(",").map((d) => `https://${d.trim()}`)
  : [];

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      if (
        allowedOrigins.some((o) => origin.startsWith(o)) ||
        origin.startsWith("http://localhost") ||
        origin.startsWith("https://localhost")
      ) {
        return callback(null, true);
      }
      callback(null, true);
    },
    credentials: true,
  }),
);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

const sessionSecret = process.env.SESSION_SECRET || "premium-tools-secret-key-change-in-prod";

const isProduction = process.env.NODE_ENV === "production";

app.use(
  session({
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: {
      secure: isProduction,
      httpOnly: true,
      maxAge: 24 * 60 * 60 * 1000,
      // Same domain in Replit (path-based routing), lax is correct and avoids
      // the browser blocking sameSite:"none" on older clients.
      sameSite: isProduction ? "lax" : "lax",
    },
  }),
);

app.use("/api", router);

// Initialize Telegram bot manager
initBotManager().catch((err) => {
  logger.error({ err }, "Failed to initialize bot manager");
});

// Self-ping keepalive — keeps server alive on free-tier hosts.
// Runs in all environments so the deployed server also stays alive.
const SELF_PING_INTERVAL = 4 * 60 * 1000; // 4 minutes

function startKeepalive() {
  const port = process.env.PORT || 8080;

  // In production, prefer to ping via the public domain if available.
  const publicDomain = process.env.REPLIT_DOMAINS
    ? process.env.REPLIT_DOMAINS.split(",")[0]?.trim()
    : null;

  const pingUrl = publicDomain
    ? `https://${publicDomain}/api/healthz`
    : `http://localhost:${port}/api/healthz`;

  setInterval(() => {
    fetch(pingUrl)
      .then(() => logger.debug({ url: pingUrl }, "Keepalive ping OK"))
      .catch(() => {
        // Fallback to local if public domain fails
        fetch(`http://localhost:${port}/api/healthz`).catch(() => {});
      });
  }, SELF_PING_INTERVAL);

  logger.info({ pingUrl, intervalMs: SELF_PING_INTERVAL }, "Keepalive started");
}

startKeepalive();

export default app;
