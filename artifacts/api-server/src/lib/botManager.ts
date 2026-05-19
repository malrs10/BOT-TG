import TelegramBot from "node-telegram-bot-api";
import { spawn, ChildProcessWithoutNullStreams } from "child_process";
import path from "path";
import { fileURLToPath } from "url";
import { db } from "@workspace/db";
import { telegramUsersTable, telegramBotsTable, toolSessionsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { logger } from "./logger.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PYTHON_SCRIPT = path.resolve(__dirname, "../python/premium_tools_combined.py");
const PYTHON_DIR = path.dirname(PYTHON_SCRIPT);

const PYTHON_PATH_ENV = [
  "/home/runner/workspace/.pythonlibs/bin",
  "/home/runner/.pythonlibs/bin",
  process.env.PATH ?? "",
].join(":");

const PYTHONPATH_ENV = [
  "/home/runner/workspace/.pythonlibs/lib/python3.11/site-packages",
  "/home/runner/.pythonlibs/lib/python3.11/site-packages",
  process.env.PYTHONPATH ?? "",
].filter(Boolean).join(":");

const SHELL = "/bin/sh";

// ─── ANSI / output cleaning ──────────────────────────────────────────────────

function stripAnsi(str: string): string {
  return str
    .replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, "")
    .replace(/\x07/g, "")
    .replace(/\x08/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
}

function cleanOutput(str: string): string {
  return stripAnsi(str).replace(/\n{3,}/g, "\n\n").trim();
}

async function sendLong(bot: TelegramBot, chatId: number, text: string): Promise<void> {
  const clean = cleanOutput(text);
  if (!clean) return;
  let remaining = clean;
  while (remaining.length > 0) {
    const chunk = remaining.slice(0, 3800);
    remaining = remaining.slice(3800);
    const trimmed = chunk.trim();
    if (!trimmed) continue;
    try {
      await bot.sendMessage(chatId, "```\n" + trimmed + "\n```", { parse_mode: "Markdown" });
    } catch {
      try { await bot.sendMessage(chatId, trimmed); } catch (e) {
        logger.error({ err: e }, "Failed to send message");
      }
    }
  }
}

// ─── Session management ───────────────────────────────────────────────────────

interface ActiveSession {
  proc: ChildProcessWithoutNullStreams;
  bot: TelegramBot;
  chatId: number;
  buffer: string;
  flushTimer: NodeJS.Timeout | null;
  lastActivity: number;
  sessionId: number | null;
  telegramId: string;
  toolName: string;
}

const activeSessions = new Map<number, ActiveSession>();
const SESSION_TIMEOUT_MS = 15 * 60 * 1000;
const FLUSH_DELAY_MS = 600;

function scheduleFlush(session: ActiveSession) {
  if (session.flushTimer) clearTimeout(session.flushTimer);
  session.flushTimer = setTimeout(async () => {
    const text = session.buffer;
    session.buffer = "";
    session.flushTimer = null;
    if (text.trim()) await sendLong(session.bot, session.chatId, text);
  }, FLUSH_DELAY_MS);
}

async function killSession(chatId: number, reason: string) {
  const session = activeSessions.get(chatId);
  if (!session) return;
  if (session.flushTimer) clearTimeout(session.flushTimer);
  if (session.buffer.trim()) {
    try { await sendLong(session.bot, session.chatId, session.buffer); } catch {}
  }
  try { session.proc.kill("SIGTERM"); } catch {}
  setTimeout(() => { try { session.proc.kill("SIGKILL"); } catch {} }, 2000);
  if (session.sessionId) {
    try {
      await db.update(toolSessionsTable)
        .set({ status: "completed" })
        .where(eq(toolSessionsTable.id, session.sessionId));
    } catch {}
  }
  activeSessions.delete(chatId);
  try {
    await session.bot.sendMessage(
      chatId,
      `Session stopped.\n\nReason: ${reason}\n\nSend /menu to start again.`,
      getToolMenuOpts()
    );
  } catch {}
}

async function startToolSession(
  bot: TelegramBot,
  chatId: number,
  telegramId: string,
  username: string | null,
  toolChoice: string,
  toolLabel: string
): Promise<void> {
  if (activeSessions.has(chatId)) {
    await killSession(chatId, "New session started");
  }

  await bot.sendMessage(
    chatId,
    `Starting ${toolLabel}...\n\nPlease wait while the tool loads.\nSend /stop or /cancel at any time to stop.`
  );

  let sessionId: number | null = null;
  try {
    const [row] = await db.insert(toolSessionsTable).values({
      telegramId, username, toolName: toolLabel, status: "running",
    }).returning({ id: toolSessionsTable.id });
    sessionId = row?.id ?? null;
  } catch {}

  logger.info({ script: PYTHON_SCRIPT, tool: toolLabel }, "Spawning Python process");

  const proc = spawn(SHELL, ["-c", `python3 "${PYTHON_SCRIPT}"`], {
    cwd: PYTHON_DIR,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      PATH: PYTHON_PATH_ENV,
      PYTHONPATH: PYTHONPATH_ENV,
      PYTHONUNBUFFERED: "1",
      PYTHONDONTWRITEBYTECODE: "1",
      TERM: "dumb",
      NO_COLOR: "1",
    },
  });

  const session: ActiveSession = {
    proc, bot, chatId,
    buffer: "",
    flushTimer: null,
    lastActivity: Date.now(),
    sessionId,
    telegramId,
    toolName: toolLabel,
  };
  activeSessions.set(chatId, session);

  setTimeout(() => {
    try { proc.stdin.write(toolChoice + "\n"); } catch {}
  }, 1000);

  proc.stdout.on("data", (chunk: Buffer) => {
    session.lastActivity = Date.now();
    session.buffer += chunk.toString("utf8");
    scheduleFlush(session);
  });

  proc.stderr.on("data", (chunk: Buffer) => {
    const txt = chunk.toString("utf8").trim();
    if (txt) logger.warn({ telegramId, tool: toolLabel, stderr: txt.slice(0, 200) }, "Python stderr");
  });

  proc.on("close", async (code) => {
    if (session.flushTimer) clearTimeout(session.flushTimer);
    if (session.buffer.trim()) await sendLong(bot, chatId, session.buffer);
    if (sessionId) {
      try {
        await db.update(toolSessionsTable)
          .set({ status: code === 0 ? "completed" : "error" })
          .where(eq(toolSessionsTable.id, sessionId));
      } catch {}
    }
    activeSessions.delete(chatId);
    try { await bot.sendMessage(chatId, "Tool session ended.\n\nSend /menu to start again.", getToolMenuOpts()); } catch {}
  });

  proc.on("error", async (err) => {
    logger.error({ err, telegramId }, "Python process error");
    activeSessions.delete(chatId);
    try { await bot.sendMessage(chatId, `Error starting tool: ${err.message}\n\nSend /menu to try again.`, getToolMenuOpts()); } catch {}
  });
}

// Kill idle sessions every 2 minutes
setInterval(async () => {
  const now = Date.now();
  for (const [chatId, session] of activeSessions) {
    if (now - session.lastActivity > SESSION_TIMEOUT_MS) {
      await killSession(chatId, "Timed out due to inactivity");
    }
  }
}, 2 * 60 * 1000);

// ─── Messages ─────────────────────────────────────────────────────────────────

const WELCOME_PENDING = `Welcome to *Premium Tools Panel*!

Your account has been registered and is pending admin approval.

You will receive a notification here once an admin approves your account.

Please wait for approval.`;

const APPROVED_NOTIF = `Your account has been *approved*!

You now have access to all premium tools.

Send /menu to get started.`;

const REJECTED_NOTIF = `Your access request was rejected.

Please contact an administrator for more information.`;

function getToolMenuOpts(): TelegramBot.SendMessageOptions {
  return {
    parse_mode: "Markdown",
    reply_markup: {
      keyboard: [
        [{ text: "1 - Spam Share" }, { text: "2 - Auto Create" }],
        [{ text: "3 - Cracking" }, { text: "/stop" }],
      ],
      resize_keyboard: true,
      one_time_keyboard: false,
    },
  };
}

// ─── Bot entry ────────────────────────────────────────────────────────────────

interface BotEntry {
  token: string;
  name: string;
  bot: TelegramBot | null;
  restartTimer: NodeJS.Timeout | null;
  // Number of consecutive 409s — used to increase backoff
  conflictCount: number;
  // Total restart attempts for non-409 errors
  restartAttempts: number;
  // Whether this entry is intentionally removed
  removed: boolean;
}

// ─── Bot Manager ──────────────────────────────────────────────────────────────

class BotManager {
  private byToken: Map<string, BotEntry> = new Map();
  private byName: Map<string, BotEntry> = new Map();

  async initialize() {
    const activeBots = await db
      .select()
      .from(telegramBotsTable)
      .where(eq(telegramBotsTable.active, true));

    for (const bot of activeBots) {
      await this.addBot(bot.token, bot.name);
    }

    const defaultToken = process.env.TELEGRAM_BOT_TOKEN;
    if (defaultToken && activeBots.length === 0) {
      try {
        const resp = await fetch(`https://api.telegram.org/bot${defaultToken}/getMe`);
        const data = await resp.json() as { ok: boolean; result?: { username?: string; first_name?: string } };
        if (data.ok && data.result) {
          const name = data.result.username || data.result.first_name || "PremiumToolsBot";
          const existing = await db.select().from(telegramBotsTable).where(eq(telegramBotsTable.token, defaultToken));
          if (existing.length === 0) {
            await db.insert(telegramBotsTable).values({ token: defaultToken, name, active: true });
          }
          await this.addBot(defaultToken, name);
        }
      } catch (e) {
        logger.error({ err: e }, "Failed to initialize default bot");
      }
    }

    // Start health watchdog after all bots initialized
    this.startWatchdog();
  }

  async addBot(token: string, name: string) {
    if (this.byToken.has(token)) return;

    const entry: BotEntry = {
      token, name,
      bot: null,
      restartTimer: null,
      conflictCount: 0,
      restartAttempts: 0,
      removed: false,
    };

    this.byToken.set(token, entry);
    this.byName.set(name, entry);
    this.launchBot(entry);
  }

  private launchBot(entry: BotEntry) {
    if (entry.removed) return;

    // Always create a fresh TelegramBot instance
    try {
      const bot = new TelegramBot(entry.token, {
        polling: {
          interval: 300,
          autoStart: true,
          params: { timeout: 10 },
        },
      });
      entry.bot = bot;
      this.setupHandlers(entry);
      logger.info({ botName: entry.name }, "Bot started polling");
    } catch (e) {
      logger.error({ err: e, botName: entry.name }, "Failed to launch bot — will retry in 10s");
      this.scheduleRelaunch(entry, 10_000);
    }
  }

  private scheduleRelaunch(entry: BotEntry, delayMs: number) {
    if (entry.removed) return;
    if (entry.restartTimer) return; // already scheduled
    logger.warn({ botName: entry.name, delayMs }, "Scheduling bot relaunch");
    entry.restartTimer = setTimeout(() => {
      entry.restartTimer = null;
      if (entry.removed) return;
      // Stop the old instance cleanly before creating a new one
      if (entry.bot) {
        try { entry.bot.stopPolling(); } catch {}
        try { entry.bot.removeAllListeners(); } catch {}
        entry.bot = null;
      }
      this.launchBot(entry);
    }, delayMs);
  }

  async removeBot(token: string) {
    const entry = this.byToken.get(token);
    if (!entry) return;
    entry.removed = true;
    if (entry.restartTimer) { clearTimeout(entry.restartTimer); entry.restartTimer = null; }
    if (entry.bot) {
      try { await entry.bot.stopPolling(); } catch {}
      try { entry.bot.removeAllListeners(); } catch {}
    }
    this.byToken.delete(token);
    this.byName.delete(entry.name);
  }

  private setupHandlers(entry: BotEntry) {
    const bot = entry.bot!;
    const botName = entry.name;

    bot.on("message", async (msg) => {
      if (entry.removed) return;
      // Successful message — reset conflict/restart counters
      entry.conflictCount = 0;
      entry.restartAttempts = 0;

      const chatId = msg.chat.id;
      const telegramId = String(msg.from?.id || chatId);
      const username = msg.from?.username || null;
      const firstName = msg.from?.first_name || null;
      const lastName = msg.from?.last_name || null;
      const text = (msg.text || "").trim();

      try {
        // /stop or /cancel — kill active session
        if (
          text === "/stop" || text === "/cancel" ||
          text.toLowerCase() === "stop" || text.toLowerCase() === "cancel"
        ) {
          if (activeSessions.has(chatId)) {
            await killSession(chatId, "Stopped by user");
          } else {
            await bot.sendMessage(chatId, "No active session to stop.", getToolMenuOpts());
          }
          return;
        }

        // Active session — forward input to Python stdin
        const existingSession = activeSessions.get(chatId);
        if (existingSession && text !== "/start" && text !== "/menu") {
          existingSession.lastActivity = Date.now();
          try {
            existingSession.proc.stdin.write(text + "\n");
          } catch {
            await bot.sendMessage(chatId, "Session error. Send /menu to start again.");
            activeSessions.delete(chatId);
          }
          return;
        }

        // Look up or register user
        const existing = await db.select().from(telegramUsersTable)
          .where(eq(telegramUsersTable.telegramId, telegramId));

        if (existing.length === 0) {
          await db.insert(telegramUsersTable).values({
            telegramId, username, firstName, lastName,
            status: "pending", botName,
          });
          await bot.sendMessage(chatId, WELCOME_PENDING, { parse_mode: "Markdown" });
          return;
        }

        const user = existing[0];

        if (user.username !== username || user.firstName !== firstName) {
          await db.update(telegramUsersTable)
            .set({ username, firstName, lastName })
            .where(eq(telegramUsersTable.telegramId, telegramId));
        }

        if (user.status === "pending") {
          await bot.sendMessage(chatId, WELCOME_PENDING, { parse_mode: "Markdown" });
          return;
        }

        if (user.status === "rejected") {
          await bot.sendMessage(chatId, REJECTED_NOTIF, { parse_mode: "Markdown" });
          return;
        }

        // ── Approved user ──
        if (text === "/start" || text === "/menu") {
          await bot.sendMessage(chatId, "*Premium Tools Panel*\n\nSelect a tool to launch:", getToolMenuOpts());
          return;
        }

        const c = text.toLowerCase();
        if (c === "1" || c.startsWith("1 -") || c.includes("spam")) {
          await startToolSession(bot, chatId, telegramId, username, "1", "Spam Share");
        } else if (c === "2" || c.startsWith("2 -") || c.includes("auto")) {
          await startToolSession(bot, chatId, telegramId, username, "2", "Auto Create (AU2 FM Maker)");
        } else if (c === "3" || c.startsWith("3 -") || c.includes("crack")) {
          await startToolSession(bot, chatId, telegramId, username, "3", "Cracking (FB Clone)");
        } else {
          await bot.sendMessage(chatId, "Select a tool:", getToolMenuOpts());
        }
      } catch (e) {
        logger.error({ err: e }, "Bot message handler error");
      }
    });

    bot.on("polling_error", (err: any) => {
      if (entry.removed) return;

      const statusCode = err?.response?.statusCode ?? err?.code;
      const is409 = statusCode === 409;

      if (is409) {
        entry.conflictCount++;
        // Backoff: 15s, 30s, 60s, 120s ... max 5 min
        const delay = Math.min(15_000 * Math.pow(2, entry.conflictCount - 1), 5 * 60 * 1000);
        logger.warn({ botName, conflictCount: entry.conflictCount, delayMs: delay },
          "Bot 409 conflict — stopping and retrying after delay");

        // IMMEDIATELY stop polling to stop the spam
        if (entry.bot) {
          try { entry.bot.stopPolling(); } catch {}
          try { entry.bot.removeAllListeners(); } catch {}
          entry.bot = null;
        }
        this.scheduleRelaunch(entry, delay);
      } else {
        entry.restartAttempts++;
        const delay = Math.min(5_000 * Math.pow(2, entry.restartAttempts - 1), 5 * 60 * 1000);
        logger.error({ err, botName, attempt: entry.restartAttempts, delayMs: delay }, "Bot polling error — restarting");

        if (entry.bot) {
          try { entry.bot.stopPolling(); } catch {}
          try { entry.bot.removeAllListeners(); } catch {}
          entry.bot = null;
        }
        this.scheduleRelaunch(entry, delay);
      }
    });

    bot.on("error", (err) => {
      if (entry.removed) return;
      logger.error({ err, botName }, "Bot general error");
    });
  }

  // ── Health watchdog ─────────────────────────────────────────────────────────
  // Every 30 seconds: for each registered (non-removed) bot, check if it's
  // actually polling. If not and there's no restart already scheduled, force a relaunch.
  private startWatchdog() {
    setInterval(() => {
      for (const [, entry] of this.byToken) {
        if (entry.removed) continue;
        if (entry.restartTimer) continue; // already scheduled, leave it
        const polling = entry.bot ? (entry.bot as any).isPolling() : false;
        if (!polling) {
          logger.warn({ botName: entry.name }, "Watchdog: bot not polling — force relaunch");
          entry.restartAttempts = 0;
          this.scheduleRelaunch(entry, 1_000);
        }
      }
    }, 30_000);
  }

  // ── Notify ──────────────────────────────────────────────────────────────────

  async notifyUserApproved(telegramId: string, userBotName?: string | null) {
    const chatIdNum = parseInt(telegramId);
    if (isNaN(chatIdNum)) return;
    if (userBotName) {
      const entry = this.byName.get(userBotName);
      if (entry?.bot) {
        try { await entry.bot.sendMessage(chatIdNum, APPROVED_NOTIF, { parse_mode: "Markdown" }); return; } catch {}
      }
    }
    for (const [, entry] of this.byToken) {
      if (!entry.bot) continue;
      try { await entry.bot.sendMessage(chatIdNum, APPROVED_NOTIF, { parse_mode: "Markdown" }); return; } catch {}
    }
  }

  async notifyUserRejected(telegramId: string, userBotName?: string | null) {
    const chatIdNum = parseInt(telegramId);
    if (isNaN(chatIdNum)) return;
    if (userBotName) {
      const entry = this.byName.get(userBotName);
      if (entry?.bot) {
        try { await entry.bot.sendMessage(chatIdNum, REJECTED_NOTIF, { parse_mode: "Markdown" }); return; } catch {}
      }
    }
    for (const [, entry] of this.byToken) {
      if (!entry.bot) continue;
      try { await entry.bot.sendMessage(chatIdNum, REJECTED_NOTIF, { parse_mode: "Markdown" }); return; } catch {}
    }
  }

  // ── Broadcast ────────────────────────────────────────────────────────────────
  // Sends a message to all approved users, using each user's registered bot.
  // Returns { sent, failed } counts.
  async broadcast(message: string): Promise<{ sent: number; failed: number }> {
    const approvedUsers = await db.select().from(telegramUsersTable)
      .where(eq(telegramUsersTable.status, "approved"));

    let sent = 0;
    let failed = 0;

    for (const user of approvedUsers) {
      const chatIdNum = parseInt(user.telegramId);
      if (isNaN(chatIdNum)) { failed++; continue; }

      let delivered = false;

      // Try the user's registered bot first
      if (user.botName) {
        const entry = this.byName.get(user.botName);
        if (entry?.bot) {
          try {
            await entry.bot.sendMessage(chatIdNum, message, { parse_mode: "Markdown" });
            delivered = true;
          } catch {}
        }
      }

      // Fallback: try any active bot
      if (!delivered) {
        for (const [, entry] of this.byToken) {
          if (!entry.bot) continue;
          try {
            await entry.bot.sendMessage(chatIdNum, message, { parse_mode: "Markdown" });
            delivered = true;
            break;
          } catch {}
        }
      }

      if (delivered) sent++; else failed++;
    }

    logger.info({ sent, failed, total: approvedUsers.length }, "Broadcast complete");
    return { sent, failed };
  }

  // ── Status ──────────────────────────────────────────────────────────────────
  getBotStatus(): Array<{ name: string; polling: boolean; conflictCount: number }> {
    const result = [];
    for (const [, entry] of this.byToken) {
      result.push({
        name: entry.name,
        polling: entry.bot ? (entry.bot as any).isPolling() : false,
        conflictCount: entry.conflictCount,
      });
    }
    return result;
  }
}

let botManagerInstance: BotManager | null = null;

export function getBotManager(): BotManager {
  if (!botManagerInstance) {
    botManagerInstance = new BotManager();
  }
  return botManagerInstance;
}

export async function initBotManager() {
  const manager = getBotManager();
  await manager.initialize();
  return manager;
}
