import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import session from "express-session";
import router from "./routes/index.js";
import { logger } from "./lib/logger.js";
import { initBotManager } from "./lib/botManager.js";

const app: Express = express();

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

app.use(
  session({
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: {
      secure: process.env.NODE_ENV === "production",
      httpOnly: true,
      maxAge: 24 * 60 * 60 * 1000,
      sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
    },
  }),
);

app.use("/api", router);

// Initialize Telegram bot manager
initBotManager().catch((err) => {
  logger.error({ err }, "Failed to initialize bot manager");
});

// Self-ping keepalive — prevents sleeping on free-tier hosts
// Pings every 4 minutes to keep the server alive
if (process.env.NODE_ENV !== "production") {
  const SELF_PING_INTERVAL = 4 * 60 * 1000; // 4 minutes
  setInterval(() => {
    const port = process.env.PORT || 8080;
    fetch(`http://localhost:${port}/api/healthz`)
      .then(() => logger.debug("Self-ping OK"))
      .catch(() => {}); // silent fail — server might still be starting
  }, SELF_PING_INTERVAL);
}

export default app;
