
import { Hono } from "hono";
import { createRequestHandler } from "react-router";

type Env = {
  DB: D1Database;
  TELEGRAM_WEBHOOK_SECRET?: string;
  TELEGRAM_BOT_TOKEN?: string;
};

type TelegramFile = {
  file_id: string;
  file_unique_id?: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
};

type TelegramMessage = {
  message_id: number;
  from?: {
    id: number;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
  text?: string;
  caption?: string;
  photo?: TelegramFile[];
  video?: TelegramFile;
  voice?: TelegramFile;
  audio?: TelegramFile;
  document?: TelegramFile;
  animation?: TelegramFile;
  video_note?: TelegramFile;
  sticker?: TelegramFile;
};

type TelegramUpdate = {
  update_id: number;
  message?: TelegramMessage;
};

const app = new Hono<{ Bindings: Env }>();

// Temporary diagnostic route
app.get("/api/check-secret", (c) => {
  return c.json({
    configured: Boolean(c.env.TELEGRAM_WEBHOOK_SECRET),
    botConfigured: Boolean(c.env.TELEGRAM_BOT_TOKEN),
  });
});

// Telegram Webhook
app.post("/api/telegram/webhook", async (c) => {
  const secret = c.env.TELEGRAM_WEBHOOK_SECRET;

  if (!secret) {
    return c.json({ error: "Webhook secret is not configured" }, 503);
  }

  const receivedSecret = c.req.header(
    "X-Telegram-Bot-Api-Secret-Token"
  );

  if (receivedSecret !== secret) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  let update: TelegramUpdate;

  try {
    update = await c.req.json<TelegramUpdate>();
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }

  if (
    !update ||
    !Number.isSafeInteger(update.update_id) ||
    update.update_id < 0
  ) {
    return c.json({ error: "Invalid update_id" }, 400);
  }

  const db = c.env.DB;

  // Claim a new update, retry a failed update,
  // or recover an update stuck for more than one minute.
  try {
    const claim = await db
      .prepare(`
        INSERT INTO telegram_updates (update_id, status)
        VALUES (?, 'received')
        ON CONFLICT(update_id) DO UPDATE SET
          status = 'received',
          received_at = CURRENT_TIMESTAMP,
          processed_at = NULL,
          error = NULL
        WHERE telegram_updates.status = 'failed'
           OR (
             telegram_updates.status = 'received'
             AND telegram_updates.received_at <=
                 datetime('now', '-1 minute')
           )
        RETURNING update_id
      `)
      .bind(update.update_id)
      .all<{ update_id: number }>();

    if (!claim.results?.length) {
      const existing = await db
        .prepare(`
          SELECT status
          FROM telegram_updates
          WHERE update_id = ?
        `)
        .bind(update.update_id)
        .first<{ status: string }>();

      if (existing?.status === "processed") {
        return c.json({ ok: true, duplicate: true });
      }

      // Ask Telegram to retry an update that may still be processing.
      return c.json({ error: "Update is being processed" }, 503);
    }
  } catch {
    return c.json({ error: "Could not register update" }, 500);
  }

  try {
    const message = update.message;
    const sender = message?.from;

    // Acknowledge updates that do not contain a regular message.
    if (!message || !sender) {
      await db
        .prepare(`
          UPDATE telegram_updates
          SET status = 'processed',
              processed_at = CURRENT_TIMESTAMP,
              error = NULL
          WHERE update_id = ?
        `)
        .bind(update.update_id)
        .run();

      return c.json({ ok: true });
    }

    let messageType = "other";
    let media: TelegramFile | undefined;

    if (message.photo?.length) {
      messageType = "photo";
      media = message.photo[message.photo.length - 1];
    } else if (message.video) {
      messageType = "video";
      media = message.video;
    } else if (message.voice) {
      messageType = "voice";
      media = message.voice;
    } else if (message.audio) {
      messageType = "audio";
      media = message.audio;
    } else if (message.document) {
      messageType = "document";
      media = message.document;
    } else if (message.animation) {
      messageType = "animation";
      media = message.animation;
    } else if (message.video_note) {
      messageType = "video_note";
      media = message.video_note;
    } else if (message.sticker) {
      messageType = "sticker";
      media = message.sticker;
    } else if (message.text) {
      messageType = "text";
    }

    const telegramId = String(sender.id);

    const statements = [
      // Save or update sender information.
      db.prepare(`
        INSERT INTO users (
          telegram_id,
          first_name,
          last_name,
          username
        )
        VALUES (?, ?, ?, ?)
        ON CONFLICT(telegram_id) DO UPDATE SET
          first_name = excluded.first_name,
          last_name = excluded.last_name,
          username = excluded.username
      `).bind(
        telegramId,
        sender.first_name ?? null,
        sender.last_name ?? null,
        sender.username ?? null
      ),

      // Save the message and its unique update ID.
      // Blocked users are not inserted.
      db.prepare(`
        INSERT INTO messages (
          user_id,
          message_type,
          text_content,
          caption,
          telegram_message_id,
          telegram_update_id
        )
        SELECT
          id,
          ?,
          ?,
          ?,
          ?,
          ?
        FROM users
        WHERE telegram_id = ?
          AND is_blocked = 0
      `).bind(
        messageType,
        message.text ?? null,
        message.caption ?? null,
        message.message_id,
        update.update_id,
        telegramId
      ),
    ];

    // Attach media only to the message created by this exact update.
    if (media) {
      statements.push(
        db.prepare(`
          INSERT INTO media (
            message_id,
            file_id,
            file_unique_id,
            file_name,
            mime_type,
            file_size,
            media_type,
            storage_key
          )
          SELECT
            id,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            NULL
          FROM messages
          WHERE telegram_update_id = ?
        `).bind(
          media.file_id,
          media.file_unique_id ?? null,
          media.file_name ?? null,
          media.mime_type ?? null,
          media.file_size ?? null,
          messageType,
          update.update_id
        )
      );
    }

    // Mark processed in the same transaction as message/media storage.
    statements.push(
      db.prepare(`
        UPDATE telegram_updates
        SET status = 'processed',
            processed_at = CURRENT_TIMESTAMP,
            error = NULL
        WHERE update_id = ?
      `).bind(update.update_id)
    );

    await db.batch(statements);

    return c.json({ ok: true });
  } catch {
    // A failed update can be claimed again by Telegram's retry.
    try {
      await db
        .prepare(`
          UPDATE telegram_updates
          SET status = 'failed',
              error = 'Message processing failed'
          WHERE update_id = ?
        `)
        .bind(update.update_id)
        .run();
    } catch {
      // Keep internal database errors private.
    }

    return c.json({ error: "Message processing failed" }, 500);
  }
});

// React Router fallback
app.get("*", (c) => {
  const requestHandler = createRequestHandler(
    () => import("virtual:react-router/server-build"),
    import.meta.env.MODE
  );

  return requestHandler(c.req.raw, {
    cloudflare: {
      env: c.env,
      ctx: c.executionCtx,
    },
  });
});

export default app;

