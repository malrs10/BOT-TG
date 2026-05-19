import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import session from "express-session";
import router from "./routes/index.js";
import { logger } from "./lib/logger.js";
import { initBotManager } from "./lib/botManager.js";

const app: Express = express();

// ─── Global crash shields ─────────────────────────────────────────────────────
// Prevents the process from dying on any unhandled error.
// Bots and server keep running even if a single request or handler throws.
process.on("uncaughtException", (err) => {
  logger.error({ err }, "Uncaught exception — server kept alive");
});
process.on("unhandledRejection", (reason) => {
  logger.error({ reason }, "Unhandled promise rejection — server kept alive");
});

// Trust the first hop (Replit's reverse proxy) so req.secure is correct
// and session cookies with secure:true are actually sent in production.
app.set("trust proxy", 1);

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return { id: req.id, method: req.method, url: req.url?.split("?")[0] };
      },
      res(res) {
        return { statusCode: res.statusCode };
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

const sessionSecret =
  process.env.SESSION_SECRET || "premium-tools-secret-key-change-in-prod";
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
      sameSite: "lax",
    },
  }),
);

app.use("/api", router);

// Initialize Telegram bot manager
initBotManager().catch((err) => {
  logger.error({ err }, "Failed to initialize bot manager");
});

// ─── Keepalive — runs every 60 seconds on ALL environments ───────────────────
// Pings both local port AND public domain to keep Replit's container awake.
// Prevents the process (and all bots inside it) from sleeping.
const KEEPALIVE_INTERVAL = 60 * 1000; // 60 seconds

function startKeepalive() {
  const port = process.env.PORT || 8080;
  const localUrl = `http://localhost:${port}/api/healthz`;

  // In production use the public domain; in dev use local only
  const publicDomain = process.env.REPLIT_DOMAINS
    ? process.env.REPLIT_DOMAINS.split(",")[0]?.trim()
    : null;
  const publicUrl = publicDomain
    ? `https://${publicDomain}/api/healthz`
    : null;

  const ping = (url: string) =>
    fetch(url, { signal: AbortSignal.timeout(10_000) }).catch(() => {});

  setInterval(() => {
    ping(localUrl);
    if (publicUrl) ping(publicUrl);
  }, KEEPALIVE_INTERVAL);

  logger.info(
    { localUrl, publicUrl, intervalMs: KEEPALIVE_INTERVAL },
    "Keepalive started",
  );
}

startKeepalive();

export default app;
