# Spam Share Bot Panel

A Telegram bot management platform where admins manage multiple bots and approve registered users who can then access premium Python tools (AU2 FM Maker, FB Clone, Spam Share).

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server (port 8080)
- `pnpm --filter @workspace/web-app run dev` — run the frontend (port 22965)
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5 + express-session
- DB: PostgreSQL + Drizzle ORM
- Bot: node-telegram-bot-api (long polling)
- Validation: Zod (zod/v4), drizzle-zod
- API codegen: Orval (from OpenAPI spec)
- Frontend: React + Vite + Tailwind CSS + shadcn/ui
- Build: esbuild (CJS bundle)

## Where things live

- `lib/api-spec/openapi.yaml` — API contract (source of truth)
- `lib/db/src/schema/index.ts` — DB schema (telegram_users, telegram_bots, tool_sessions)
- `artifacts/api-server/src/` — Express API server
- `artifacts/api-server/src/lib/botManager.ts` — Telegram bot polling manager
- `artifacts/api-server/python/premium_tools_combined.py` — Python tools (untouched original)
- `artifacts/web-app/src/` — React frontend

## Architecture decisions

- Bot manager is singleton — initialized once in app.ts, supports multiple simultaneous bots
- Sessions stored in-memory (express-session) — stateless cookie-based auth for admin
- Python tools executed via child_process spawn — output not streamed in MVP, status tracked in DB
- Bot token from env TELEGRAM_BOT_TOKEN auto-registered on first boot if no bots in DB
- Admin credentials from env (ADMIN_USERNAME / ADMIN_PASSWORD), default: admin / admin098

## Product

- Admin logs in at `/` → sees dashboard at `/admin`
- Admin panel shows: total users, pending approvals, active bots, recent tool sessions
- Users page: table of all Telegram users with pending/approved/rejected status; approve/reject/delete actions
- Bots page: manage multiple bot tokens; add by pasting token, toggle active/inactive
- When a user sends /start to any active bot → automatically registered as "pending"
- Admin approves → bot sends approval message → user can access tool menu on Telegram
- Tools page: execution history table

## User preferences

- App name: "Premium Tools Panel" (not "Spam Share Panel", not "Nika Sharer")
- Admin credentials: username=admin, password=admin098
- Python tools run ONLY through the Telegram bot — website is admin-only (approve/reject users, manage bots)
- Python tools must remain untouched — all logic/flow preserved
- No emojis in UI
- Bot must stay alive always — self-ping keepalive in app.ts every 4 minutes

## Deployment

### Render
- See `render.yaml` in root — deploys both API (web service) and frontend (static site)
- Set `TELEGRAM_BOT_TOKEN` and `ADMIN_PASSWORD` secrets manually in Render dashboard
- Database auto-provisioned from render.yaml

### Vercel (frontend only)
- See `vercel.json` — deploy frontend as static site
- Update the API URL rewrite in vercel.json to point to your Render API URL

### Replit
- Already running — workflows configured for api-server and web-app

## Gotchas

- Run `pnpm run typecheck:libs` after changing DB schema before building api-server
- After changing openapi.yaml, run codegen before building frontend
- Bot polling uses long-poll — one bot token = one polling connection; don't run same token twice
- `TELEGRAM_BOT_TOKEN` env var seeds the first bot automatically on fresh deploy

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
