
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

function randomHex(bytes: number): string {
  const data = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(data, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function hashCode(value: string): Promise<string> {
  const data = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("");
}

function getCookie(c: any, name: string): string | null {
  const cookie = c.req.header("Cookie") || "";
  const match = cookie.match(
    new RegExp("(?:^|;\\s*)" + name + "=([^;]*)")
  );
  return match ? decodeURIComponent(match[1]) : null;
}

async function getSession(c: any) {
  const sessionId = getCookie(c, "havashi_session");
  if (!sessionId) return null;

  const session = await c.env.DB.prepare(`
    SELECT s.telegram_id, a.role
    FROM admin_sessions s
    JOIN admins a ON a.telegram_id = s.telegram_id
    WHERE s.id = ?
      AND s.expires_at > ?
      AND a.is_active = 1
  `)
    .bind(sessionId, new Date().toISOString())
    .first<{ telegram_id: string; role: string }>();

  return session || null;
}

function safeFilename(value: string): string {
  return value
    .replace(/[\\/:*?"<>|\r\n]/g, "_")
    .slice(0, 180) || "telegram-file";
}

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

  try {
    const claim = await db.prepare(`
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
      const existing = await db.prepare(
        "SELECT status FROM telegram_updates WHERE update_id = ?"
      )
        .bind(update.update_id)
        .first<{ status: string }>();

      if (existing?.status === "processed") {
        return c.json({ ok: true, duplicate: true });
      }

      return c.json({ error: "Update is being processed" }, 503);
    }
  } catch {
    return c.json({ error: "Could not register update" }, 500);
  }

  try {
    const message = update.message;
    const sender = message?.from;

    if (!message || !sender) {
      await db.prepare(`
        UPDATE telegram_updates
        SET status = 'processed',
            processed_at = CURRENT_TIMESTAMP,
            error = NULL
        WHERE update_id = ?
      `).bind(update.update_id).run();

      return c.json({ ok: true });
    }

    const telegramId = String(sender.id);

    // Login code request
    if (
      message.text?.trim() === "/login" ||
      message.text?.trim().startsWith("/login@")
    ) {
      const admin = await db.prepare(`
        SELECT telegram_id
        FROM admins
        WHERE telegram_id = ?
          AND is_active = 1
      `).bind(telegramId).first();

      if (admin && c.env.TELEGRAM_BOT_TOKEN) {
        const code = String(
          crypto.getRandomValues(new Uint32Array(1))[0] % 1000000
        ).padStart(6, "0");

        const codeHash = await hashCode(telegramId + ":" + code);
        const expiresAt = new Date(
          Date.now() + 5 * 60 * 1000
        ).toISOString();

        await db.prepare(`
          INSERT INTO login_codes (
            telegram_id, code_hash, expires_at, attempts
          )
          VALUES (?, ?, ?, 0)
          ON CONFLICT(telegram_id) DO UPDATE SET
            code_hash = excluded.code_hash,
            expires_at = excluded.expires_at,
            attempts = 0,
            created_at = CURRENT_TIMESTAMP
        `).bind(telegramId, codeHash, expiresAt).run();

        const response = await fetch(
          `https://api.telegram.org/bot${c.env.TELEGRAM_BOT_TOKEN}/sendMessage`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              chat_id: telegramId,
              text:
                `کد ورود پنل حواشی: ${code}\n` +
                "این کد تا ۵ دقیقه اعتبار دارد. آن را در اختیار کسی قرار ندهید."
            })
          }
        );

        if (!response.ok) {
          throw new Error("Telegram message delivery failed");
        }
      }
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

    const statements = [
      db.prepare(`
        INSERT INTO users (
          telegram_id, first_name, last_name, username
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

      db.prepare(`
        INSERT INTO messages (
          user_id,
          message_type,
          text_content,
          caption,
          telegram_message_id,
          telegram_update_id
        )
        SELECT id, ?, ?, ?, ?, ?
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
      )
    ];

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
            id, ?, ?, ?, ?, ?, ?, NULL
          FROM messages
          WHERE telegram_update_id = ?
          ORDER BY id DESC
          LIMIT 1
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
    try {
      await db.prepare(`
        UPDATE telegram_updates
        SET status = 'failed',
            error = 'Message processing failed'
        WHERE update_id = ?
      `).bind(update.update_id).run();
    } catch {}

    return c.json({ error: "Message processing failed" }, 500);
  }
});

// Login with Telegram one-time code
app.post("/api/auth/login", async (c) => {
  let body: { telegram_id?: string; code?: string };

  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid request" }, 400);
  }

  const telegramId = String(body.telegram_id || "");
  const code = String(body.code || "");

  if (!/^\d{5,15}$/.test(telegramId) || !/^\d{6}$/.test(code)) {
    return c.json({ error: "Invalid credentials" }, 400);
  }

  const admin = await c.env.DB.prepare(`
    SELECT role
    FROM admins
    WHERE telegram_id = ?
      AND is_active = 1
  `).bind(telegramId).first<{ role: string }>();

  if (!admin) {
    return c.json({ error: "Invalid credentials" }, 401);
  }

  const record = await c.env.DB.prepare(`
    SELECT code_hash, expires_at, attempts
    FROM login_codes
    WHERE telegram_id = ?
  `).bind(telegramId).first<{
    code_hash: string;
    expires_at: string;
    attempts: number;
  }>();

  if (
    !record ||
    record.attempts >= 5 ||
    Date.parse(record.expires_at) <= Date.now()
  ) {
    return c.json({ error: "Code expired or unavailable" }, 401);
  }

  const submittedHash = await hashCode(telegramId + ":" + code);

  if (submittedHash !== record.code_hash) {
    await c.env.DB.prepare(`
      UPDATE login_codes
      SET attempts = attempts + 1
      WHERE telegram_id = ?
    `).bind(telegramId).run();

    return c.json({ error: "Incorrect code" }, 401);
  }

  const sessionId = randomHex(32);
  const sessionExpiry = new Date(
    Date.now() + 7 * 24 * 60 * 60 * 1000
  ).toISOString();

  await c.env.DB.batch([
    c.env.DB.prepare(`
      DELETE FROM login_codes WHERE telegram_id = ?
    `).bind(telegramId),

    c.env.DB.prepare(`
      INSERT INTO admin_sessions (id, telegram_id, expires_at)
      VALUES (?, ?, ?)
    `).bind(sessionId, telegramId, sessionExpiry)
  ]);

  c.header(
    "Set-Cookie",
    `havashi_session=${sessionId}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=604800`
  );

  return c.json({ ok: true, role: admin.role });
});

// Check current login
app.get("/api/auth/me", async (c) => {
  const session = await getSession(c);

  if (!session) {
    return c.json({ authenticated: false }, 401);
  }

  return c.json({
    authenticated: true,
    telegram_id: session.telegram_id,
    role: session.role
  });
});

// Logout
app.post("/api/auth/logout", async (c) => {
  const sessionId = getCookie(c, "havashi_session");

  if (sessionId) {
    await c.env.DB.prepare(`
      DELETE FROM admin_sessions WHERE id = ?
    `).bind(sessionId).run();
  }

  c.header(
    "Set-Cookie",
    "havashi_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0"
  );

  return c.json({ ok: true });
});

// Send private reply to message sender
app.post("/api/messages/:id/reply", async (c) => {
  const session = await getSession(c);

  if (!session) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  let body: { text?: string };

  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid request" }, 400);
  }

  const replyText = String(body.text || "").trim();

  if (!replyText || replyText.length > 4096) {
    return c.json(
      { error: "متن پاسخ باید بین ۱ تا ۴۰۹۶ کاراکتر باشد." },
      400
    );
  }

  const messageId = Number(c.req.param("id"));

  if (!Number.isSafeInteger(messageId) || messageId <= 0) {
    return c.json({ error: "Invalid message ID" }, 400);
  }

  const token = c.env.TELEGRAM_BOT_TOKEN;

  if (!token) {
    return c.json({ error: "Telegram bot is not configured" }, 503);
  }

  try {
    const message = await c.env.DB.prepare(`
      SELECT u.telegram_id, u.is_blocked
      FROM messages m
      JOIN users u ON u.id = m.user_id
      WHERE m.id = ?
    `)
      .bind(messageId)
      .first<{ telegram_id: string; is_blocked: number }>();

    if (!message) {
      return c.json({ error: "Message not found" }, 404);
    }

    if (message.is_blocked) {
      return c.json({ error: "این کاربر مسدود شده است." }, 403);
    }

    const telegramResponse = await fetch(
      `https://api.telegram.org/bot${token}/sendMessage`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          chat_id: message.telegram_id,
          text: replyText
        })
      }
    );

    const result = await telegramResponse.json() as {
      ok: boolean;
      description?: string;
    };

    if (!telegramResponse.ok || !result.ok) {
      return c.json(
        {
          error: "ارسال پاسخ در تلگرام انجام نشد.",
          details: result.description || "Telegram API error"
        },
        502
      );
    }

    return c.json({ ok: true, message: "پاسخ ارسال شد." });

  } catch {
    return c.json({ error: "Reply delivery failed" }, 500);
  }
});

// Secure media delivery through Telegram
app.get("/api/media/:id", async (c) => {
  const session = await getSession(c);

  if (!session) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const mediaId = Number(c.req.param("id"));

  if (!Number.isSafeInteger(mediaId) || mediaId <= 0) {
    return c.json({ error: "Invalid media ID" }, 400);
  }

  const token = c.env.TELEGRAM_BOT_TOKEN;

  if (!token) {
    return c.json({ error: "Telegram bot is not configured" }, 503);
  }

  try {
    const media = await c.env.DB.prepare(`
      SELECT
        file_id,
        file_name,
        mime_type,
        media_type
      FROM media
      WHERE id = ?
    `).bind(mediaId).first<{
      file_id: string;
      file_name: string | null;
      mime_type: string | null;
      media_type: string;
    }>();

    if (!media) {
      return c.json({ error: "Media not found" }, 404);
    }

    const fileInfoResponse = await fetch(
      `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(media.file_id)}`
    );

    if (!fileInfoResponse.ok) {
      return c.json({ error: "Could not retrieve Telegram file" }, 502);
    }

    const fileInfo = await fileInfoResponse.json() as {
      ok: boolean;
      result?: { file_path?: string };
    };

    const filePath = fileInfo.result?.file_path;

    if (!fileInfo.ok || !filePath) {
      return c.json({ error: "Telegram file path unavailable" }, 502);
    }

    const telegramFileResponse = await fetch(
      `https://api.telegram.org/file/bot${token}/${filePath}`
    );

    if (!telegramFileResponse.ok || !telegramFileResponse.body) {
      return c.json({ error: "Could not download Telegram file" }, 502);
    }

    const inlineTypes = [
      "photo",
      "video",
      "voice",
      "audio",
      "animation",
      "video_note",
      "sticker"
    ];

    const filename = safeFilename(
      media.file_name || `${media.media_type}-${mediaId}`
    );

    const contentType =
      media.mime_type ||
      telegramFileResponse.headers.get("Content-Type") ||
      "application/octet-stream";

    const disposition = inlineTypes.includes(media.media_type)
      ? "inline"
      : "attachment";

    const headers = new Headers();
    headers.set("Content-Type", contentType);
    headers.set(
      "Content-Disposition",
      `${disposition}; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
    );
    headers.set("Cache-Control", "private, no-store");
    headers.set("X-Content-Type-Options", "nosniff");

    const contentLength =
      telegramFileResponse.headers.get("Content-Length");

    if (contentLength) {
      headers.set("Content-Length", contentLength);
    }

    return new Response(telegramFileResponse.body, {
      status: 200,
      headers
    });

  } catch {
    return c.json({ error: "Media delivery failed" }, 502);
  }
});

// Protected inbox API
app.get("/api/messages", async (c) => {
  const session = await getSession(c);

  if (!session) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  try {
    const result = await c.env.DB.prepare(`
      SELECT
        m.id,
        m.message_type,
        m.text_content,
        m.caption,
        m.status,
        m.created_at,
        m.reply_to_post_number,
        u.telegram_id,
        u.first_name,
        u.last_name,
        u.username,
        (
          SELECT json_group_array(
            json_object(
              'id', media.id,
              'media_type', media.media_type,
              'file_name', media.file_name,
              'mime_type', media.mime_type,
              'file_size', media.file_size,
              'url', '/api/media/' || media.id
            )
          )
          FROM media
          WHERE media.message_id = m.id
        ) AS media
      FROM messages m
      JOIN users u ON u.id = m.user_id
      ORDER BY m.id DESC
      LIMIT 100
    `).all<any>();

    const messages = (result.results || []).map((message: any) => {
      let media = [];

      try {
        media = typeof message.media === "string"
          ? JSON.parse(message.media)
          : message.media || [];
      } catch {
        media = [];
      }

      return {
        ...message,
        media
      };
    });

    return c.json({
      ok: true,
      messages
    });

  } catch {
    return c.json({ error: "Could not load messages" }, 500);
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
      ctx: c.executionCtx
    }
  });
});

export default app;
