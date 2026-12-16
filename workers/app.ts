
import { Hono } from "hono";
import { createRequestHandler } from "react-router";

type Env = {
  DB: D1Database;
  TELEGRAM_WEBHOOK_SECRET?: string;
};

const app = new Hono<{ Bindings: Env }>();

// Telegram Webhook
app.post("/api/telegram/webhook", async (c) => {
  const secret = c.env.TELEGRAM_WEBHOOK_SECRET;

  if (!secret) {
    return c.json(
      { error: "Webhook secret is not configured" },
      503
    );
  }

  const receivedSecret = c.req.header(
    "X-Telegram-Bot-Api-Secret-Token"
  );

  if (receivedSecret !== secret) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  let update: { update_id?: number };

  try {
    update = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }

  if (
    !Number.isSafeInteger(update.update_id) ||
    update.update_id === undefined
  ) {
    return c.json({ error: "Invalid update_id" }, 400);
  }

  try {
    await c.env.DB.prepare(
      `INSERT OR IGNORE INTO telegram_updates
       (update_id, status, received_at)
       VALUES (?, 'received', CURRENT_TIMESTAMP)`
    )
      .bind(update.update_id)
      .run();

    return c.json({ ok: true });
  } catch {
    return c.json({ error: "Database error" }, 500);
  }
});

// React Router
app.get("*", (c) => {
  const requestHandler = createRequestHandler(
    () => import("virtual:react-router/server-build"),
    import.meta.env.MODE,
  );

  return requestHandler(c.req.raw, {
    cloudflare: { env: c.env, ctx: c.executionCtx },
  });
});

export default app;
