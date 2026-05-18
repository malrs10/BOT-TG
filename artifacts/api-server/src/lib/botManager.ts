import TelegramBot from "node-telegram-bot-api";
import { spawn, ChildProcessWithoutNullStreams } from "child_process";
import path from "path";
import { fileURLToPath } from "url";
import { db } from "@workspace/db";
import { telegramUsersTable, telegramBotsTable, toolSessionsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { logger } from "./logger.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// esbuild bundles to dist/index.mjs so __dirname = artifacts/api-server/dist/
// ../python/ resolves to artifacts/api-server/python/
const PYTHON_SCRIPT = path.resolve(__dirname, "../python/premium_tools_combined.py");
const PYTHON_DIR = path.dirname(PYTHON_SCRIPT);

// Build a PATH that guarantees python3 is found — prepend all known Replit python locations
const PYTHON_PATH_ENV = [
  "/home/runner/workspace/.pythonlibs/bin",
  "/home/runner/.pythonlibs/bin",
  process.env.PATH ?? "",
].join(":");

// PYTHONPATH so pip packages installed via Replit's pip are importable
const PYTHONPATH_ENV = [
  "/home/runner/workspace/.pythonlibs/lib/python3.11/site-packages",
  "/home/runner/.pythonlibs/lib/python3.11/site-packages",
  process.env.PYTHONPATH ?? "",
].filter(Boolean).join(":");

// We spawn via /bin/sh so the shell resolves python3 through the PATH above.
// Spawning the symlink directly fails because the Nix-wrapped binary needs
// the shell's wrapper to set up its environment correctly.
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
  return stripAnsi(str)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Send long text in chunks respecting Telegram's 4096 char limit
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
      try {
        await bot.sendMessage(chatId, trimmed);
      } catch (e) {
        logger.error({ err: e }, "Failed to send message to user");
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

const SESSION_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutes idle
const FLUSH_DELAY_MS = 600;                 // wait 600ms of silence before flushing

function scheduleFlush(session: ActiveSession) {
  if (session.flushTimer) clearTimeout(session.flushTimer);
  session.flushTimer = setTimeout(async () => {
    const text = session.buffer;
    session.buffer = "";
    session.flushTimer = null;
    if (text.trim()) {
      await sendLong(session.bot, session.chatId, text);
    }
  }, FLUSH_DELAY_MS);
}

async function killSession(chatId: number, reason: string) {
  const session = activeSessions.get(chatId);
  if (!session) return;
  if (session.flushTimer) clearTimeout(session.flushTimer);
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
    await session.bot.sendMessage(chatId, `Session ended: ${reason}\n\nSend /menu to start again.`);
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
    `Starting ${toolLabel}...\n\nPlease wait while the tool loads.\nSend /cancel at any time to stop.`
  );

  let sessionId: number | null = null;
  try {
    const [row] = await db.insert(toolSessionsTable).values({
      telegramId,
      username,
      toolName: toolLabel,
      status: "running",
    }).returning({ id: toolSessionsTable.id });
    sessionId = row?.id ?? null;
  } catch {}

  logger.info({ script: PYTHON_SCRIPT, tool: toolLabel }, "Spawning Python process via shell");

  // Spawn via /bin/sh so the shell resolves python3 using PATH
  // Direct spawn of the Nix symlink fails (ENOENT) because the Nix wrapper
  // needs the shell to set up its environment variables first.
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
    proc,
    bot,
    chatId,
    buffer: "",
    flushTimer: null,
    lastActivity: Date.now(),
    sessionId,
    telegramId,
    toolName: toolLabel,
  };

  activeSessions.set(chatId, session);

  // Write the tool choice to stdin after a short delay so Python reads it from
  // the pipe buffer when it reaches the master_menu input() call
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
    if (session.buffer.trim()) {
      await sendLong(bot, chatId, session.buffer);
    }
    if (sessionId) {
      try {
        await db.update(toolSessionsTable)
          .set({ status: code === 0 ? "completed" : "error" })
          .where(eq(toolSessionsTable.id, sessionId));
      } catch {}
    }
    activeSessions.delete(chatId);
    try {
      await bot.sendMessage(chatId, `Tool session ended.\n\nSend /menu to start again.`);
    } catch {}
  });

  proc.on("error", async (err) => {
    logger.error({ err, telegramId }, "Python process error");
    activeSessions.delete(chatId);
    try {
      await bot.sendMessage(chatId, `Error starting tool: ${err.message}\n\nSend /menu to try again.`);
    } catch {}
  });
}

// Kill idle sessions every 2 minutes
setInterval(async () => {
  const now = Date.now();
  for (const [chatId, session] of activeSessions) {
    if (now - session.lastActivity > SESSION_TIMEOUT_MS) {
      await killSession(chatId, "Session timed out due to inactivity");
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
        [{ text: "3 - Cracking" }, { text: "/cancel" }],
      ],
      resize_keyboard: true,
      one_time_keyboard: false,
    },
  };
}

// ─── Bot Manager ──────────────────────────────────────────────────────────────

class BotManager {
  private bots: Map<string, TelegramBot> = new Map();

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
  }

  async addBot(token: string, name: string) {
    if (this.bots.has(token)) return;
    try {
      const bot = new TelegramBot(token, {
        polling: {
          interval: 300,
          autoStart: true,
          params: { timeout: 10 },
        },
      });
      this.setupHandlers(bot, name);
      this.bots.set(token, bot);
      logger.info({ botName: name }, "Bot started polling");
    } catch (e) {
      logger.error({ err: e, botName: name }, "Failed to start bot");
    }
  }

  async removeBot(token: string) {
    const bot = this.bots.get(token);
    if (bot) {
      try { await bot.stopPolling(); } catch {}
      this.bots.delete(token);
    }
  }

  private setupHandlers(bot: TelegramBot, botName: string) {
    bot.on("message", async (msg) => {
      const chatId = msg.chat.id;
      const telegramId = String(msg.from?.id || chatId);
      const username = msg.from?.username || null;
      const firstName = msg.from?.first_name || null;
      const lastName = msg.from?.last_name || null;
      const text = (msg.text || "").trim();

      try {
        // /cancel — always handled first
        if (text === "/cancel" || text.toLowerCase() === "cancel") {
          if (activeSessions.has(chatId)) {
            await killSession(chatId, "Cancelled by user");
          } else {
            await bot.sendMessage(chatId, "No active session to cancel.");
          }
          return;
        }

        // Active session — forward anything except /start and /menu to Python stdin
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
        const existing = await db
          .select()
          .from(telegramUsersTable)
          .where(eq(telegramUsersTable.telegramId, telegramId));

        if (existing.length === 0) {
          await db.insert(telegramUsersTable).values({
            telegramId,
            username,
            firstName,
            lastName,
            status: "pending",
            botName,
          });
          await bot.sendMessage(chatId, WELCOME_PENDING, { parse_mode: "Markdown" });
          return;
        }

        const user = existing[0];

        // Silently update profile info if changed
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
          await bot.sendMessage(
            chatId,
            "*Premium Tools Panel*\n\nSelect a tool to launch:",
            getToolMenuOpts()
          );
          return;
        }

        // Tool selection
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

    bot.on("polling_error", (err) => {
      logger.error({ err }, "Bot polling error — will auto-retry");
    });

    bot.on("error", (err) => {
      logger.error({ err }, "Bot error");
    });
  }

  async notifyUserApproved(telegramId: string) {
    for (const [, bot] of this.bots) {
      try {
        await bot.sendMessage(parseInt(telegramId), APPROVED_NOTIF, { parse_mode: "Markdown" });
        return;
      } catch {}
    }
  }

  async notifyUserRejected(telegramId: string) {
    for (const [, bot] of this.bots) {
      try {
        await bot.sendMessage(parseInt(telegramId), REJECTED_NOTIF, { parse_mode: "Markdown" });
        return;
      } catch {}
    }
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
