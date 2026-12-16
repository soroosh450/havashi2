
import { Hono } from "hono";
import { createRequestHandler } from "react-router";

type Env = {
  DB: D1Database;
  TELEGRAM_WEBHOOK_SECRET?: string;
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
    !Number.isSafeInteger(update.update_id) ||
    update.update_id < 0
  ) {
    return c.json({ error: "Invalid update_id" }, 400);
  }

  try {
    const statements = [
      c.env.DB.prepare(`
        INSERT INTO telegram_updates (update_id, status)
        VALUES (?, 'received')
        ON CONFLICT(update_id) DO UPDATE SET
          status = 'received',
          error = NULL
        WHERE telegram_updates.status = 'failed'
      `).bind(update.update_id)
    ];

    const message = update.message;
    const sender = message?.from;

    if (message && sender) {
      const telegramId = String(sender.id);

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

      statements.push(
        c.env.DB.prepare(`
          INSERT INTO users (
            telegram_id, first_name, last_name, username
          )
          SELECT ?, ?, ?, ?
          WHERE EXISTS (
            SELECT 1 FROM telegram_updates
            WHERE update_id = ? AND status = 'received'
          )
          ON CONFLICT(telegram_id) DO UPDATE SET
            first_name = excluded.first_name,
            last_name = excluded.last_name,
            username = excluded.username
        `).bind(
          telegramId,
          sender.first_name ?? null,
          sender.last_name ?? null,
          sender.username ?? null,
          update.update_id
        )
      );

      statements.push(
        c.env.DB.prepare(`
          INSERT INTO messages (
            user_id,
            message_type,
            text_content,
            caption,
            telegram_message_id
          )
          SELECT
            id, ?, ?, ?, ?
          FROM users
          WHERE telegram_id = ?
            AND is_blocked = 0
            AND EXISTS (
              SELECT 1 FROM telegram_updates
              WHERE update_id = ? AND status = 'received'
            )
        `).bind(
          messageType,
          message.text ?? null,
          message.caption ?? null,
          message.message_id,
          telegramId,
          update.update_id
        )
      );

      if (media) {
        statements.push(
          c.env.DB.prepare(`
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
              m.id, ?, ?, ?, ?, ?, ?, NULL
            FROM messages m
            JOIN users u ON u.id = m.user_id
            WHERE u.telegram_id = ?
              AND m.telegram_message_id = ?
              AND EXISTS (
                SELECT 1 FROM telegram_updates
                WHERE update_id = ? AND status = 'received'
              )
          `).bind(
            media.file_id,
            media.file_unique_id ?? null,
            media.file_name ?? null,
            media.mime_type ?? null,
            media.file_size ?? null,
            messageType,
            telegramId,
            message.message_id,
            update.update_id
          )
        );
      }
    }

    statements.push(
      c.env.DB.prepare(`
        UPDATE telegram_updates
        SET status = 'processed',
            processed_at = CURRENT_TIMESTAMP,
            error = NULL
        WHERE update_id = ? AND status = 'received'
      `).bind(update.update_id)
    );

    await c.env.DB.batch(statements);

    return c.json({ ok: true });
  } catch {
    return c.json({ error: "Message processing failed" }, 500);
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
