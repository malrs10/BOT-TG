import TelegramBot from "node-telegram-bot-api";
import { spawn, ChildProcessWithoutNullStreams } from "child_process";
import path from "path";
import { fileURLToPath } from "url";
import { db } from "@workspace/db";
import {
  telegramUsersTable,
  telegramBotsTable,
  toolSessionsTable,
} from "@workspace/db";
import { eq } from "drizzle-orm";
import { logger } from "./logger.js";

// ─── Python environment ────────────────────────────────────────────────────────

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
]
  .filter(Boolean)
  .join(":");

const SHELL = "/bin/sh";

// ─── Admin config ─────────────────────────────────────────────────────────────
// The Telegram username that can control bots via private messages.
// Set ADMIN_TELEGRAM_USERNAME env var to override (without @).
const ADMIN_TELEGRAM_USERNAME =
  (process.env.ADMIN_TELEGRAM_USERNAME || "rajh").toLowerCase();

// ─── ANSI / output cleaning ───────────────────────────────────────────────────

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

async function sendLong(
  bot: TelegramBot,
  chatId: number,
  text: string,
): Promise<void> {
  const clean = cleanOutput(text);
  if (!clean) return;
  let remaining = clean;
  while (remaining.length > 0) {
    const chunk = remaining.slice(0, 3800);
    remaining = remaining.slice(3800);
    const trimmed = chunk.trim();
    if (!trimmed) continue;
    try {
      await bot.sendMessage(chatId, "```\n" + trimmed + "\n```", {
        parse_mode: "Markdown",
      });
    } catch {
      try {
        await bot.sendMessage(chatId, trimmed);
      } catch (e) {
        logger.error({ err: e }, "Failed to send message");
      }
    }
  }
}

// ─── Tool session management ──────────────────────────────────────────────────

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
    try {
      await sendLong(session.bot, session.chatId, session.buffer);
    } catch {}
  }
  try {
    session.proc.kill("SIGTERM");
  } catch {}
  setTimeout(() => {
    try {
      session.proc.kill("SIGKILL");
    } catch {}
  }, 2000);
  if (session.sessionId) {
    try {
      await db
        .update(toolSessionsTable)
        .set({ status: "completed" })
        .where(eq(toolSessionsTable.id, session.sessionId));
    } catch {}
  }
  activeSessions.delete(chatId);
  try {
    await session.bot.sendMessage(
      chatId,
      `Session stopped.\n\nReason: ${reason}\n\nSend /menu to start again.`,
      getToolMenuOpts(),
    );
  } catch {}
}

async function startToolSession(
  bot: TelegramBot,
  chatId: number,
  telegramId: string,
  username: string | null,
  toolChoice: string,
  toolLabel: string,
): Promise<void> {
  if (activeSessions.has(chatId)) {
    await killSession(chatId, "New session started");
  }

  await bot.sendMessage(
    chatId,
    `Starting ${toolLabel}...\n\nPlease wait while the tool loads.\nSend /stop or /cancel at any time to stop.`,
  );

  let sessionId: number | null = null;
  try {
    const [row] = await db
      .insert(toolSessionsTable)
      .values({ telegramId, username, toolName: toolLabel, status: "running" })
      .returning({ id: toolSessionsTable.id });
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

  setTimeout(() => {
    try {
      proc.stdin.write(toolChoice + "\n");
    } catch {}
  }, 1000);

  proc.stdout.on("data", (chunk: Buffer) => {
    session.lastActivity = Date.now();
    session.buffer += chunk.toString("utf8");
    scheduleFlush(session);
  });

  proc.stderr.on("data", (chunk: Buffer) => {
    const txt = chunk.toString("utf8").trim();
    if (txt)
      logger.warn(
        { telegramId, tool: toolLabel, stderr: txt.slice(0, 200) },
        "Python stderr",
      );
  });

  proc.on("close", async (code) => {
    if (session.flushTimer) clearTimeout(session.flushTimer);
    if (session.buffer.trim()) await sendLong(bot, chatId, session.buffer);
    if (sessionId) {
      try {
        await db
          .update(toolSessionsTable)
          .set({ status: code === 0 ? "completed" : "error" })
          .where(eq(toolSessionsTable.id, sessionId));
      } catch {}
    }
    activeSessions.delete(chatId);
    try {
      await bot.sendMessage(
        chatId,
        "Tool session ended.\n\nSend /menu to start again.",
        getToolMenuOpts(),
      );
    } catch {}
  });

  proc.on("error", async (err) => {
    logger.error({ err, telegramId }, "Python process error");
    activeSessions.delete(chatId);
    try {
      await bot.sendMessage(
        chatId,
        `Error starting tool: ${err.message}\n\nSend /menu to try again.`,
        getToolMenuOpts(),
      );
    } catch {}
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

// ─── Static messages ──────────────────────────────────────────────────────────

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
  conflictCount: number;
  restartAttempts: number;
  removed: boolean;
  // Admin manually paused this bot via Telegram command
  adminPaused: boolean;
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

    for (const b of activeBots) {
      await this.addBot(b.token, b.name);
    }

    // Seed default bot from env if DB is empty
    const defaultToken = process.env.TELEGRAM_BOT_TOKEN;
    if (defaultToken && activeBots.length === 0) {
      try {
        const resp = await fetch(
          `https://api.telegram.org/bot${defaultToken}/getMe`,
        );
        const data = (await resp.json()) as {
          ok: boolean;
          result?: { username?: string; first_name?: string };
        };
        if (data.ok && data.result) {
          const name =
            data.result.username || data.result.first_name || "PremiumToolsBot";
          const existing = await db
            .select()
            .from(telegramBotsTable)
            .where(eq(telegramBotsTable.token, defaultToken));
          if (existing.length === 0) {
            await db
              .insert(telegramBotsTable)
              .values({ token: defaultToken, name, active: true });
          }
          await this.addBot(defaultToken, name);
        }
      } catch (e) {
        logger.error({ err: e }, "Failed to initialize default bot");
      }
    }

    this.startWatchdog();
  }

  // ── Add / Remove ────────────────────────────────────────────────────────────

  async addBot(token: string, name: string) {
    if (this.byToken.has(token)) return;
    const entry: BotEntry = {
      token,
      name,
      bot: null,
      restartTimer: null,
      conflictCount: 0,
      restartAttempts: 0,
      removed: false,
      adminPaused: false,
    };
    this.byToken.set(token, entry);
    this.byName.set(name, entry);
    this.launchBot(entry);
  }

  async removeBot(token: string) {
    const entry = this.byToken.get(token);
    if (!entry) return;
    entry.removed = true;
    if (entry.restartTimer) {
      clearTimeout(entry.restartTimer);
      entry.restartTimer = null;
    }
    this.stopBotInstance(entry);
    this.byToken.delete(token);
    this.byName.delete(entry.name);
  }

  private stopBotInstance(entry: BotEntry) {
    if (!entry.bot) return;
    try {
      entry.bot.stopPolling();
    } catch {}
    try {
      entry.bot.removeAllListeners();
    } catch {}
    entry.bot = null;
  }

  // ── Launch / Restart ────────────────────────────────────────────────────────

  private launchBot(entry: BotEntry) {
    if (entry.removed || entry.adminPaused) return;
    try {
      const bot = new TelegramBot(entry.token, {
        polling: { interval: 300, autoStart: true, params: { timeout: 10 } },
      });
      entry.bot = bot;
      this.setupHandlers(entry);
      logger.info({ botName: entry.name }, "Bot started polling");
    } catch (e) {
      logger.error({ err: e, botName: entry.name }, "Bot launch failed — retrying in 10s");
      this.scheduleRelaunch(entry, 10_000);
    }
  }

  private scheduleRelaunch(entry: BotEntry, delayMs: number) {
    if (entry.removed || entry.adminPaused) return;
    if (entry.restartTimer) return; // already queued
    logger.warn({ botName: entry.name, delayMs }, "Bot relaunch scheduled");
    entry.restartTimer = setTimeout(() => {
      entry.restartTimer = null;
      if (entry.removed || entry.adminPaused) return;
      this.stopBotInstance(entry);
      this.launchBot(entry);
    }, delayMs);
  }

  // ── Admin: pause / resume a bot via Telegram command ────────────────────────

  private adminPauseBot(entry: BotEntry) {
    entry.adminPaused = true;
    if (entry.restartTimer) {
      clearTimeout(entry.restartTimer);
      entry.restartTimer = null;
    }
    this.stopBotInstance(entry);
    logger.info({ botName: entry.name }, "Bot paused by admin command");
  }

  private adminResumeBot(entry: BotEntry) {
    entry.adminPaused = false;
    entry.conflictCount = 0;
    entry.restartAttempts = 0;
    this.launchBot(entry);
    logger.info({ botName: entry.name }, "Bot resumed by admin command");
  }

  // ── Handlers ────────────────────────────────────────────────────────────────

  private setupHandlers(entry: BotEntry) {
    const bot = entry.bot!;
    const botName = entry.name;

    bot.on("message", async (msg) => {
      if (entry.removed || entry.adminPaused) return;

      // Successful message — reset error counters
      entry.conflictCount = 0;
      entry.restartAttempts = 0;

      const chatId = msg.chat.id;
      const telegramId = String(msg.from?.id || chatId);
      const username = (msg.from?.username || "").toLowerCase();
      const firstName = msg.from?.first_name || null;
      const lastName = msg.from?.last_name || null;
      const text = (msg.text || "").trim();
      const textLower = text.toLowerCase();

      try {
        // ── Admin commands (only for ADMIN_TELEGRAM_USERNAME) ────────────────
        if (username === ADMIN_TELEGRAM_USERNAME) {
          // "bot off" — pause THIS bot's polling
          if (textLower === "bot off") {
            this.adminPauseBot(entry);
            try {
              await bot.sendMessage(
                chatId,
                `Bot *${botName}* is now OFF.\n\nSend "bot on" to turn it back on.`,
                { parse_mode: "Markdown" },
              );
            } catch {}
            return;
          }

          // "bot on" — if this bot somehow still receives messages while paused
          // (shouldn't happen, but handle gracefully)
          if (textLower === "bot on") {
            entry.adminPaused = false;
            try {
              await bot.sendMessage(
                chatId,
                `Bot *${botName}* is already ON and running.`,
                { parse_mode: "Markdown" },
              );
            } catch {}
            return;
          }

          // "all off" — pause ALL bots
          if (textLower === "all off") {
            const names: string[] = [];
            for (const [, e] of this.byToken) {
              if (!e.removed) {
                names.push(e.name);
                this.adminPauseBot(e);
              }
            }
            try {
              await bot.sendMessage(
                chatId,
                `All bots paused: ${names.join(", ")}\n\nSend "all on" to resume all.`,
              );
            } catch {}
            return;
          }

          // "all on" — resume ALL bots
          if (textLower === "all on") {
            const names: string[] = [];
            for (const [, e] of this.byToken) {
              if (!e.removed && e.adminPaused) {
                names.push(e.name);
                this.adminResumeBot(e);
              }
            }
            try {
              await bot.sendMessage(
                chatId,
                names.length
                  ? `Resumed bots: ${names.join(", ")}`
                  : "All bots are already running.",
              );
            } catch {}
            return;
          }

          // "status" — show all bot statuses
          if (textLower === "status" || textLower === "bot status") {
            const lines: string[] = ["*Bot Status:*\n"];
            for (const [, e] of this.byToken) {
              const polling = e.bot ? (e.bot as any).isPolling() : false;
              const state = e.adminPaused
                ? "PAUSED (admin)"
                : polling
                  ? "ONLINE"
                  : e.restartTimer
                    ? "RESTARTING..."
                    : "OFFLINE";
              lines.push(`• ${e.name}: ${state}`);
            }
            try {
              await bot.sendMessage(chatId, lines.join("\n"), {
                parse_mode: "Markdown",
              });
            } catch {}
            return;
          }

          // "help" — show admin commands
          if (textLower === "help" || textLower === "admin help") {
            try {
              await bot.sendMessage(
                chatId,
                `*Admin Commands:*\n\n` +
                  `• \`bot off\` — pause this bot\n` +
                  `• \`bot on\` — resume this bot\n` +
                  `• \`all off\` — pause all bots\n` +
                  `• \`all on\` — resume all bots\n` +
                  `• \`status\` — see all bot statuses\n\n` +
                  `These commands work even if the website is down.`,
                { parse_mode: "Markdown" },
              );
            } catch {}
            return;
          }
        }

        // ── /stop or /cancel — kill active session ───────────────────────────
        if (
          text === "/stop" ||
          text === "/cancel" ||
          textLower === "stop" ||
          textLower === "cancel"
        ) {
          if (activeSessions.has(chatId)) {
            await killSession(chatId, "Stopped by user");
          } else {
            await bot.sendMessage(
              chatId,
              "No active session to stop.",
              getToolMenuOpts(),
            );
          }
          return;
        }

        // ── Active session — forward to Python stdin ──────────────────────────
        const existingSession = activeSessions.get(chatId);
        if (existingSession && text !== "/start" && text !== "/menu") {
          existingSession.lastActivity = Date.now();
          try {
            existingSession.proc.stdin.write(text + "\n");
          } catch {
            await bot.sendMessage(
              chatId,
              "Session error. Send /menu to start again.",
            );
            activeSessions.delete(chatId);
          }
          return;
        }

        // ── Look up or register user ─────────────────────────────────────────
        const existing = await db
          .select()
          .from(telegramUsersTable)
          .where(eq(telegramUsersTable.telegramId, telegramId));

        if (existing.length === 0) {
          await db.insert(telegramUsersTable).values({
            telegramId,
            username: msg.from?.username || null,
            firstName,
            lastName,
            status: "pending",
            botName,
          });
          await bot.sendMessage(chatId, WELCOME_PENDING, {
            parse_mode: "Markdown",
          });
          return;
        }

        const user = existing[0];

        // Silently update profile info if changed
        if (
          user.username !== (msg.from?.username || null) ||
          user.firstName !== firstName
        ) {
          await db
            .update(telegramUsersTable)
            .set({ username: msg.from?.username || null, firstName, lastName })
            .where(eq(telegramUsersTable.telegramId, telegramId));
        }

        if (user.status === "pending") {
          await bot.sendMessage(chatId, WELCOME_PENDING, {
            parse_mode: "Markdown",
          });
          return;
        }

        if (user.status === "rejected") {
          await bot.sendMessage(chatId, REJECTED_NOTIF, {
            parse_mode: "Markdown",
          });
          return;
        }

        // ── Approved user ────────────────────────────────────────────────────
        if (text === "/start" || text === "/menu") {
          await bot.sendMessage(
            chatId,
            "*Premium Tools Panel*\n\nSelect a tool to launch:",
            getToolMenuOpts(),
          );
          return;
        }

        const c = textLower;
        if (c === "1" || c.startsWith("1 -") || c.includes("spam")) {
          await startToolSession(bot, chatId, telegramId, msg.from?.username || null, "1", "Spam Share");
        } else if (c === "2" || c.startsWith("2 -") || c.includes("auto")) {
          await startToolSession(bot, chatId, telegramId, msg.from?.username || null, "2", "Auto Create (AU2 FM Maker)");
        } else if (c === "3" || c.startsWith("3 -") || c.includes("crack")) {
          await startToolSession(bot, chatId, telegramId, msg.from?.username || null, "3", "Cracking (FB Clone)");
        } else {
          await bot.sendMessage(chatId, "Select a tool:", getToolMenuOpts());
        }
      } catch (e) {
        logger.error({ err: e }, "Bot message handler error");
      }
    });

    bot.on("polling_error", (err: any) => {
      if (entry.removed || entry.adminPaused) return;

      const statusCode = err?.response?.statusCode ?? err?.code;
      const is409 = statusCode === 409;

      if (is409) {
        entry.conflictCount++;
        // Exponential backoff: 15s, 30s, 60s, 120s, max 5 min
        const delay = Math.min(
          15_000 * Math.pow(2, entry.conflictCount - 1),
          5 * 60 * 1000,
        );
        logger.warn(
          { botName, conflictCount: entry.conflictCount, delayMs: delay },
          "Bot 409 conflict — stopping polling and retrying after delay",
        );
        // Immediately stop polling to end the error spam
        this.stopBotInstance(entry);
        this.scheduleRelaunch(entry, delay);
      } else {
        entry.restartAttempts++;
        const delay = Math.min(
          5_000 * Math.pow(2, entry.restartAttempts - 1),
          5 * 60 * 1000,
        );
        logger.error(
          { err, botName, attempt: entry.restartAttempts, delayMs: delay },
          "Bot polling error — restarting",
        );
        this.stopBotInstance(entry);
        this.scheduleRelaunch(entry, delay);
      }
    });

    bot.on("error", (err) => {
      if (entry.removed) return;
      logger.error({ err, botName }, "Bot error");
    });
  }

  // ── Health watchdog ─────────────────────────────────────────────────────────
  // Every 30 seconds: verify each bot is alive. Force-restart any dead one.
  private startWatchdog() {
    setInterval(() => {
      for (const [, entry] of this.byToken) {
        if (entry.removed || entry.adminPaused) continue;
        if (entry.restartTimer) continue; // already scheduled
        const isPolling = entry.bot
          ? (entry.bot as any).isPolling()
          : false;
        if (!isPolling) {
          logger.warn(
            { botName: entry.name },
            "Watchdog: bot not polling — force relaunch in 1s",
          );
          entry.restartAttempts = 0;
          this.scheduleRelaunch(entry, 1_000);
        }
      }
    }, 30_000);
  }

  // ── Notifications ────────────────────────────────────────────────────────────

  async notifyUserApproved(telegramId: string, userBotName?: string | null) {
    const chatIdNum = parseInt(telegramId);
    if (isNaN(chatIdNum)) return;
    if (userBotName) {
      const entry = this.byName.get(userBotName);
      if (entry?.bot) {
        try {
          await entry.bot.sendMessage(chatIdNum, APPROVED_NOTIF, {
            parse_mode: "Markdown",
          });
          return;
        } catch {}
      }
    }
    for (const [, entry] of this.byToken) {
      if (!entry.bot) continue;
      try {
        await entry.bot.sendMessage(chatIdNum, APPROVED_NOTIF, {
          parse_mode: "Markdown",
        });
        return;
      } catch {}
    }
  }

  async notifyUserRejected(telegramId: string, userBotName?: string | null) {
    const chatIdNum = parseInt(telegramId);
    if (isNaN(chatIdNum)) return;
    if (userBotName) {
      const entry = this.byName.get(userBotName);
      if (entry?.bot) {
        try {
          await entry.bot.sendMessage(chatIdNum, REJECTED_NOTIF, {
            parse_mode: "Markdown",
          });
          return;
        } catch {}
      }
    }
    for (const [, entry] of this.byToken) {
      if (!entry.bot) continue;
      try {
        await entry.bot.sendMessage(chatIdNum, REJECTED_NOTIF, {
          parse_mode: "Markdown",
        });
        return;
      } catch {}
    }
  }

  // ── Broadcast ────────────────────────────────────────────────────────────────

  async broadcast(message: string): Promise<{ sent: number; failed: number }> {
    const approvedUsers = await db
      .select()
      .from(telegramUsersTable)
      .where(eq(telegramUsersTable.status, "approved"));

    let sent = 0;
    let failed = 0;

    for (const user of approvedUsers) {
      const chatIdNum = parseInt(user.telegramId);
      if (isNaN(chatIdNum)) {
        failed++;
        continue;
      }
      let delivered = false;
      if (user.botName) {
        const entry = this.byName.get(user.botName);
        if (entry?.bot) {
          try {
            await entry.bot.sendMessage(chatIdNum, message, {
              parse_mode: "Markdown",
            });
            delivered = true;
          } catch {}
        }
      }
      if (!delivered) {
        for (const [, entry] of this.byToken) {
          if (!entry.bot) continue;
          try {
            await entry.bot.sendMessage(chatIdNum, message, {
              parse_mode: "Markdown",
            });
            delivered = true;
            break;
          } catch {}
        }
      }
      if (delivered) sent++;
      else failed++;
    }

    logger.info(
      { sent, failed, total: approvedUsers.length },
      "Broadcast complete",
    );
    return { sent, failed };
  }

  // ── Status ────────────────────────────────────────────────────────────────────

  getBotStatus(): Array<{
    name: string;
    polling: boolean;
    adminPaused: boolean;
    conflictCount: number;
  }> {
    const result = [];
    for (const [, entry] of this.byToken) {
      result.push({
        name: entry.name,
        polling: entry.bot ? (entry.bot as any).isPolling() : false,
        adminPaused: entry.adminPaused,
        conflictCount: entry.conflictCount,
      });
    }
    return result;
  }
}

// ─── Singleton ────────────────────────────────────────────────────────────────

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
