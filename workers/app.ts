
import { Hono } from "hono";
import { createRequestHandler } from "react-router";

type Env = {
  DB: D1Database;
  TELEGRAM_WEBHOOK_SECRET?: string;
  TELEGRAM_BOT_TOKEN?: string;
};

type Admin = {
  telegram_id: string;
  role: "owner" | "admin";
  is_active: number;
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
  chat: {
    id: number;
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

type TelegramApiResult<T> = {
  ok: boolean;
  result?: T;
  description?: string;
};

const app = new Hono<{ Bindings: Env }>();

const COOKIE_NAME = "havashi_session";
const SESSION_DAYS = 7;
const LOGIN_CODE_MINUTES = 5;
const MAX_REPLY_LENGTH = 4096;
const MAX_MEDIA_SIZE = 20 * 1024 * 1024;

function jsonError(message: string, status = 400) {
  return Response.json({ success: false, error: message }, { status });
}

function jsonSuccess(data: unknown = {}) {
  return Response.json({ success: true, ...((data as object) || {}) });
}

function normalizeDigits(value: string) {
  return value
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
}

function randomCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function randomId() {
  return crypto.randomUUID();
}

async function sha256(value: string) {
  const data = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function getCookie(request: Request, name: string) {
  const cookie = request.headers.get("Cookie") || "";
  const item = cookie
    .split(";")
    .map((x) => x.trim())
    .find((x) => x.startsWith(name + "="));

  return item ? decodeURIComponent(item.substring(name.length + 1)) : null;
}

function setSessionCookie(token: string) {
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}`;
}

function clearSessionCookie() {
  return `${COOKIE_NAME}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
}

function checkOrigin(request: Request) {
  const origin = request.headers.get("Origin");

  if (!origin) return true;

  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

async function telegramApi<T>(
  env: Env,
  method: string,
  body: unknown
): Promise<TelegramApiResult<T>> {
  if (!env.TELEGRAM_BOT_TOKEN) {
    throw new Error("Telegram bot token is not configured");
  }

  const response = await fetch(
    `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }
  );

  return await response.json() as TelegramApiResult<T>;
}

async function audit(
  db: D1Database,
  adminId: string,
  action: string,
  details?: string
) {
  await db.prepare(`
    INSERT INTO admin_logs
      (admin_telegram_id, action, details)
    VALUES (?, ?, ?)
  `).bind(adminId, action, details || null).run();
}

async function getAdmin(
  db: D1Database,
  request: Request
): Promise<Admin | null> {
  const token = getCookie(request, COOKIE_NAME);
  if (!token) return null;

  const result = await db.prepare(`
    SELECT a.telegram_id, a.role, a.is_active
    FROM admin_sessions s
    JOIN admins a ON a.telegram_id = s.telegram_id
    WHERE s.id = ?
      AND s.expires_at > datetime('now')
      AND a.is_active = 1
    LIMIT 1
  `).bind(token).first<Admin>();

  return result || null;
}

async function requireAdmin(
  db: D1Database,
  request: Request
): Promise<Admin | null> {
  return getAdmin(db, request);
}

function isOwner(admin: Admin) {
  return admin.role === "owner";
}

async function getUserByMessage(
  db: D1Database,
  messageId: number
) {
  return db.prepare(`
    SELECT m.id, m.user_id, m.status, m.telegram_message_id,
           u.telegram_id, u.first_name, u.username, u.is_blocked
    FROM messages m
    JOIN users u ON u.id = m.user_id
    WHERE m.id = ?
  `).bind(messageId).first<any>();
}

function extractFiles(message: TelegramMessage) {
  const files: Array<TelegramFile & { media_type: string }> = [];

  if (message.photo?.length) {
    const photo = message.photo[message.photo.length - 1];
    files.push({ ...photo, media_type: "photo" });
  }

  const types: Array<[keyof TelegramMessage, string]> = [
    ["video", "video"],
    ["voice", "voice"],
    ["audio", "audio"],
    ["document", "document"],
    ["animation", "animation"],
    ["video_note", "video_note"],
    ["sticker", "sticker"],
  ];

  for (const [key, type] of types) {
    const file = message[key] as TelegramFile | undefined;
    if (file?.file_id) {
      files.push({ ...file, media_type: type });
    }
  }

  return files;
}

function parseReplyNumber(text: string) {
  const normalized = normalizeDigits(text);
  const match = normalized.match(/^\s*جواب\s+(\d+)\s*(?:\n|$)/i);
  return match ? Number(match[1]) : null;
}

async function sendLoginCode(
  env: Env,
  telegramId: number,
  code: string
) {
  return telegramApi(env, "sendMessage", {
    chat_id: telegramId,
    text:
      `کد ورود به پنل حواشی:\n\n${code}\n\n` +
      `این کد تا ${LOGIN_CODE_MINUTES} دقیقه معتبر است.`,
  });
}

async function handleTelegramMessage(
  env: Env,
  message: TelegramMessage
) {
  const db = env.DB;
  const sender = message.from;

  if (!sender) return;

  await db.prepare(`
    INSERT INTO users
      (telegram_id, first_name, last_name, username)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(telegram_id) DO UPDATE SET
      first_name = excluded.first_name,
      last_name = excluded.last_name,
      username = excluded.username
  `).bind(
    String(sender.id),
    sender.first_name || null,
    sender.last_name || null,
    sender.username || null
  ).run();

  const user = await db.prepare(`
    SELECT id, is_blocked
    FROM users
    WHERE telegram_id = ?
  `).bind(String(sender.id)).first<any>();

  if (!user || user.is_blocked) return;

  const text = message.text || "";
  const normalizedText = normalizeDigits(text).trim();

  if (normalizedText === "/login") {
    const admin = await db.prepare(`
      SELECT telegram_id
      FROM admins
      WHERE telegram_id = ? AND is_active = 1
    `).bind(String(sender.id)).first();

    if (!admin) {
      await telegramApi(env, "sendMessage", {
        chat_id: sender.id,
        text: "شما اجازه ورود به پنل حواشی را ندارید.",
      });
      return;
    }

    const code = randomCode();
    const hash = await sha256(code);
    const expires = new Date(Date.now() + LOGIN_CODE_MINUTES * 60000)
      .toISOString();

    await db.prepare(`
      INSERT INTO login_codes
        (telegram_id, code_hash, expires_at, attempts)
      VALUES (?, ?, ?, 0)
      ON CONFLICT(telegram_id) DO UPDATE SET
        code_hash = excluded.code_hash,
        expires_at = excluded.expires_at,
        attempts = 0,
        created_at = CURRENT_TIMESTAMP
    `).bind(String(sender.id), hash, expires).run();

    await sendLoginCode(env, sender.id, code);
    return;
  }

  const files = extractFiles(message);
  const replyNumber = text ? parseReplyNumber(text) : null;

  let status = "new";

  if (replyNumber !== null) {
    const exists = await db.prepare(`
      SELECT post_number
      FROM published_posts
      WHERE post_number = ?
    `).bind(replyNumber).first();

    if (!exists) {
      status = "needs_review";
    }
  }

  let messageType = "text";

  if (files.length) {
    messageType = files[0].media_type;
  }

  const inserted = await db.prepare(`
    INSERT INTO messages (
      user_id,
      message_type,
      text_content,
      caption,
      status,
      telegram_message_id,
      reply_to_post_number,
      telegram_update_id
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    user.id,
    messageType,
    message.text || null,
    message.caption || null,
    status,
    message.message_id,
    replyNumber,
    null
  ).run();

  const messageId = Number(inserted.meta.last_row_id);

  for (const file of files) {
    await db.prepare(`
      INSERT INTO media (
        message_id,
        file_id,
        file_unique_id,
        file_name,
        mime_type,
        file_size,
        media_type
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(
      messageId,
      file.file_id,
      file.file_unique_id || null,
      file.file_name || null,
      file.mime_type || null,
      file.file_size || null,
      file.media_type
    ).run();
  }
}

// --------------------------------------------------
// TELEGRAM WEBHOOK
// --------------------------------------------------

app.post("/api/telegram/webhook", async (c) => {
  const secret = c.req.header("X-Telegram-Bot-Api-Secret-Token");

  if (
    !c.env.TELEGRAM_WEBHOOK_SECRET ||
    secret !== c.env.TELEGRAM_WEBHOOK_SECRET
  ) {
    return jsonError("Unauthorized", 401);
  }

  let update: TelegramUpdate;

  try {
    update = await c.req.json<TelegramUpdate>();
  } catch {
    return jsonError("Invalid JSON");
  }

  if (!Number.isInteger(update.update_id)) {
    return jsonError("Invalid update_id");
  }

  const db = c.env.DB;

  const inserted = await db.prepare(`
    INSERT INTO telegram_updates (update_id, status)
    VALUES (?, 'received')
    ON CONFLICT(update_id) DO NOTHING
  `).bind(update.update_id).run();

  if (inserted.meta.changes === 0) {
    return jsonSuccess({ duplicate: true });
  }

  try {
    if (update.message) {
      await handleTelegramMessage(c.env, update.message);
    }

    await db.prepare(`
      UPDATE telegram_updates
      SET status = 'processed',
          processed_at = CURRENT_TIMESTAMP,
          error = NULL
      WHERE update_id = ?
    `).bind(update.update_id).run();

    return jsonSuccess();
  } catch (error) {
    await db.prepare(`
      UPDATE telegram_updates
      SET status = 'failed',
          error = ?
      WHERE update_id = ?
    `).bind(
      error instanceof Error ? error.message : String(error),
      update.update_id
    ).run();

    return jsonError("Webhook processing failed", 500);
  }
});

// --------------------------------------------------
// AUTHENTICATION
// --------------------------------------------------

app.post("/api/auth/login", async (c) => {
  if (!checkOrigin(c.req.raw)) return jsonError("Invalid origin", 403);

  const body = await c.req.json<{
    telegram_id?: string;
    code?: string;
  }>().catch(() => ({}));

  const telegramId = String(body.telegram_id || "").trim();
  const code = normalizeDigits(String(body.code || "")).trim();

  if (!telegramId || !/^\d{6}$/.test(code)) {
    return jsonError("شناسه تلگرام یا کد ورود نامعتبر است.");
  }

  const admin = await c.env.DB.prepare(`
    SELECT telegram_id, role
    FROM admins
    WHERE telegram_id = ? AND is_active = 1
  `).bind(telegramId).first<any>();

  if (!admin) return jsonError("دسترسی مجاز نیست.", 403);

  const login = await c.env.DB.prepare(`
    SELECT code_hash, expires_at, attempts
    FROM login_codes
    WHERE telegram_id = ?
  `).bind(telegramId).first<any>();

  if (!login) return jsonError("کد ورود پیدا نشد.");

  if (
    login.attempts >= 5 ||
    new Date(login.expires_at).getTime() < Date.now()
  ) {
    await c.env.DB.prepare(`
      DELETE FROM login_codes WHERE telegram_id = ?
    `).bind(telegramId).run();

    return jsonError("کد منقضی شده است. دوباره /login بفرستید.");
  }

  const hash = await sha256(code);

  if (hash !== login.code_hash) {
    await c.env.DB.prepare(`
      UPDATE login_codes
      SET attempts = attempts + 1
      WHERE telegram_id = ?
    `).bind(telegramId).run();

    return jsonError("کد ورود اشتباه است.");
  }

  await c.env.DB.prepare(`
    DELETE FROM login_codes WHERE telegram_id = ?
  `).bind(telegramId).run();

  const sessionId = randomId();
  const expiry = new Date(Date.now() + SESSION_DAYS * 86400000)
    .toISOString();

  await c.env.DB.prepare(`
    INSERT INTO admin_sessions (id, telegram_id, expires_at)
    VALUES (?, ?, ?)
  `).bind(sessionId, telegramId, expiry).run();

  await audit(c.env.DB, telegramId, "login", "ورود به پنل");

  c.header("Set-Cookie", setSessionCookie(sessionId));
  return jsonSuccess({
    admin: {
      telegram_id: telegramId,
      role: admin.role,
    },
  });
});

app.get("/api/auth/me", async (c) => {
  const admin = await requireAdmin(c.env.DB, c.req.raw);

  if (!admin) return jsonError("Unauthorized", 401);

  return jsonSuccess({ admin });
});

app.post("/api/auth/logout", async (c) => {
  if (!checkOrigin(c.req.raw)) return jsonError("Invalid origin", 403);

  const token = getCookie(c.req.raw, COOKIE_NAME);

  if (token) {
    await c.env.DB.prepare(`
      DELETE FROM admin_sessions WHERE id = ?
    `).bind(token).run();
  }

  c.header("Set-Cookie", clearSessionCookie());
  return jsonSuccess();
});

// --------------------------------------------------
// MESSAGE INBOX
// --------------------------------------------------

app.get("/api/messages", async (c) => {
  const admin = await requireAdmin(c.env.DB, c.req.raw);
  if (!admin) return jsonError("Unauthorized", 401);

  const status = c.req.query("status");
  const search = c.req.query("q");
  const from = c.req.query("from");
  const to = c.req.query("to");
  const userId = c.req.query("user_id");

  const limit = Math.min(
    Math.max(Number(c.req.query("limit") || 50), 1),
    100
  );

  const offset = Math.max(Number(c.req.query("offset") || 0), 0);

  let sql = `
    SELECT
      m.*,
      u.telegram_id,
      u.first_name,
      u.last_name,
      u.username,
      u.is_blocked,
      (
        SELECT COUNT(*)
        FROM message_replies r
        WHERE r.original_message_id = m.id
      ) AS reply_count,
      (
        SELECT COUNT(*)
        FROM media x
        WHERE x.message_id = m.id
      ) AS media_count
    FROM messages m
    JOIN users u ON u.id = m.user_id
    WHERE 1 = 1
  `;

  const values: unknown[] = [];

  if (status) {
    sql += " AND m.status = ?";
    values.push(status);
  }

  if (userId) {
    sql += " AND m.user_id = ?";
    values.push(Number(userId));
  }

  if (search) {
    sql += `
      AND (
        m.text_content LIKE ?
        OR m.caption LIKE ?
        OR u.username LIKE ?
        OR u.first_name LIKE ?
        OR u.telegram_id LIKE ?
      )
    `;
    const term = `%${search}%`;
    values.push(term, term, term, term, term);
  }

  if (from) {
    sql += " AND datetime(m.created_at) >= datetime(?)";
    values.push(from);
  }

  if (to) {
    sql += " AND datetime(m.created_at) <= datetime(?)";
    values.push(to);
  }

  sql += " ORDER BY m.id DESC LIMIT ? OFFSET ?";
  values.push(limit, offset);

  const result = await c.env.DB.prepare(sql)
    .bind(...values)
    .all();

  const messages = result.results || [];

  for (const item of messages as any[]) {
    const media = await c.env.DB.prepare(`
      SELECT id, file_name, mime_type, file_size, media_type
      FROM media
      WHERE message_id = ?
    `).bind(item.id).all();

    item.media = media.results || [];
  }

  return jsonSuccess({
    messages,
    limit,
    offset,
    has_more: messages.length === limit,
  });
});

app.get("/api/messages/:id", async (c) => {
  const admin = await requireAdmin(c.env.DB, c.req.raw);
  if (!admin) return jsonError("Unauthorized", 401);

  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return jsonError("Invalid ID");

  const message = await c.env.DB.prepare(`
    SELECT m.*, u.telegram_id, u.first_name, u.last_name,
           u.username, u.is_blocked
    FROM messages m
    JOIN users u ON u.id = m.user_id
    WHERE m.id = ?
  `).bind(id).first<any>();

  if (!message) return jsonError("Message not found", 404);

  const media = await c.env.DB.prepare(`
    SELECT id, file_name, mime_type, file_size, media_type
    FROM media
    WHERE message_id = ?
  `).bind(id).all();

  const replies = await c.env.DB.prepare(`
    SELECT r.*, a.role
    FROM message_replies r
    LEFT JOIN admins a ON a.telegram_id = r.admin_telegram_id
    WHERE r.original_message_id = ?
    ORDER BY r.id ASC
  `).bind(id).all();

  const reviews = await c.env.DB.prepare(`
    SELECT *
    FROM message_reviews
    WHERE message_id = ?
    ORDER BY id DESC
  `).bind(id).all();

  const published = await c.env.DB.prepare(`
    SELECT post_number, published_at
    FROM published_posts
    WHERE message_id = ?
  `).bind(id).first();

  return jsonSuccess({
    message,
    media: media.results || [],
    replies: replies.results || [],
    reviews: reviews.results || [],
    publication: published || null,
  });
});

// Mark read / unread / archive
app.patch("/api/messages/:id/status", async (c) => {
  if (!checkOrigin(c.req.raw)) return jsonError("Invalid origin", 403);

  const admin = await requireAdmin(c.env.DB, c.req.raw);
  if (!admin) return jsonError("Unauthorized", 401);

  const id = Number(c.req.param("id"));
  const body = await c.req.json<{ status?: string }>().catch(() => ({}));

  const allowed = ["new", "read", "archived", "needs_review"];

  if (!Number.isInteger(id) || !allowed.includes(body.status || "")) {
    return jsonError("Invalid status or ID");
  }

  const result = await c.env.DB.prepare(`
    UPDATE messages
    SET status = ?
    WHERE id = ?
  `).bind(body.status, id).run();

  if (!result.meta.changes) return jsonError("Message not found", 404);

  await audit(c.env.DB, admin.telegram_id, "message_status", `${id}: ${body.status}`);

  return jsonSuccess();
});

// --------------------------------------------------
// MESSAGE REVIEWS
// --------------------------------------------------

app.post("/api/messages/:id/review", async (c) => {
  if (!checkOrigin(c.req.raw)) return jsonError("Invalid origin", 403);

  const admin = await requireAdmin(c.env.DB, c.req.raw);
  if (!admin) return jsonError("Unauthorized", 401);

  const id = Number(c.req.param("id"));

  const body = await c.req.json<{
    decision?: string;
    note?: string;
  }>().catch(() => ({}));

  const decision = body.decision;
  const allowed = ["approved", "rejected", "needs_review"];

  if (!Number.isInteger(id) || !allowed.includes(decision || "")) {
    return jsonError("Invalid review");
  }

  const message = await c.env.DB.prepare(`
    SELECT id FROM messages WHERE id = ?
  `).bind(id).first();

  if (!message) return jsonError("Message not found", 404);

  await c.env.DB.prepare(`
    INSERT INTO message_reviews (
      message_id,
      admin_telegram_id,
      decision,
      note
    )
    VALUES (?, ?, ?, ?)
  `).bind(
    id,
    admin.telegram_id,
    decision,
    String(body.note || "").slice(0, 2000) || null
  ).run();

  await c.env.DB.prepare(`
    UPDATE messages
    SET status = ?,
        reviewed_at = CURRENT_TIMESTAMP,
        reviewed_by = ?
    WHERE id = ?
  `).bind(decision, admin.telegram_id, id).run();

  await audit(c.env.DB, admin.telegram_id, "message_review", `${id}: ${decision}`);

  return jsonSuccess();
});

// --------------------------------------------------
// PRIVATE TEXT REPLY
// --------------------------------------------------

app.post("/api/messages/:id/reply", async (c) => {
  if (!checkOrigin(c.req.raw)) return jsonError("Invalid origin", 403);

  const admin = await requireAdmin(c.env.DB, c.req.raw);
  if (!admin) return jsonError("Unauthorized", 401);

  const id = Number(c.req.param("id"));

  const body = await c.req.json<{ text?: string }>().catch(() => ({}));
  const text = String(body.text || "").trim();

  if (!Number.isInteger(id) || !text || text.length > MAX_REPLY_LENGTH) {
    return jsonError("متن پاسخ نامعتبر است.");
  }

  const message = await getUserByMessage(c.env.DB, id);

  if (!message) return jsonError("Message not found", 404);
  if (message.is_blocked) return jsonError("این کاربر مسدود شده است.");

  const sent = await telegramApi<TelegramMessage>(
    c.env,
    "sendMessage",
    {
      chat_id: message.telegram_id,
      text,
    }
  );

  if (!sent.ok || !sent.result) {
    return jsonError(sent.description || "ارسال پاسخ ناموفق بود.", 502);
  }

  const inserted = await c.env.DB.prepare(`
    INSERT INTO message_replies (
      original_message_id,
      admin_telegram_id,
      reply_text,
      telegram_message_id
    )
    VALUES (?, ?, ?, ?)
  `).bind(
    id,
    admin.telegram_id,
    text,
    sent.result.message_id
  ).run();

  await audit(c.env.DB, admin.telegram_id, "text_reply", `message=${id}`);

  return jsonSuccess({
    reply_id: inserted.meta.last_row_id,
    telegram_message_id: sent.result.message_id,
  });
});

// --------------------------------------------------
// PRIVATE MEDIA REPLY
// --------------------------------------------------

app.post("/api/messages/:id/reply-media", async (c) => {
  if (!checkOrigin(c.req.raw)) return jsonError("Invalid origin", 403);

  const admin = await requireAdmin(c.env.DB, c.req.raw);
  if (!admin) return jsonError("Unauthorized", 401);

  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return jsonError("Invalid ID");

  const message = await getUserByMessage(c.env.DB, id);

  if (!message) return jsonError("Message not found", 404);
  if (message.is_blocked) return jsonError("این کاربر مسدود شده است.");

  let form: FormData;

  try {
    form = await c.req.formData();
  } catch {
    return jsonError("فرم رسانه معتبر نیست.");
  }

  const file = form.get("file");
  const caption = String(form.get("caption") || "").slice(0, 1024);
  const requestedType = String(form.get("media_type") || "document");

  if (!(file instanceof File)) {
    return jsonError("فایل انتخاب نشده است.");
  }

  if (file.size === 0 || file.size > MAX_MEDIA_SIZE) {
    return jsonError("حجم فایل نامعتبر است. حداکثر ۲۰ مگابایت.");
  }

  const allowedTypes = [
    "photo",
    "video",
    "document",
    "audio",
    "voice",
  ];

  if (!allowedTypes.includes(requestedType)) {
    return jsonError("نوع رسانه پشتیبانی نمی‌شود.");
  }

  const telegramForm = new FormData();
  telegramForm.set("chat_id", message.telegram_id);
  telegramForm.set(requestedType, file, file.name);

  if (caption && requestedType !== "voice") {
    telegramForm.set("caption", caption);
  }

  const response = await fetch(
    `https://api.telegram.org/bot${c.env.TELEGRAM_BOT_TOKEN}/send${requestedType[0].toUpperCase()}${requestedType.slice(1)}`,
    {
      method: "POST",
      body: telegramForm,
    }
  );

  const sent = await response.json() as TelegramApiResult<TelegramMessage>;

  if (!sent.ok || !sent.result) {
    return jsonError(sent.description || "ارسال رسانه ناموفق بود.", 502);
  }

  const resultMessage = sent.result;
  const files = extractFiles(resultMessage);

  const replyText = caption || "";

  const inserted = await c.env.DB.prepare(`
    INSERT INTO message_replies (
      original_message_id,
      admin_telegram_id,
      reply_text,
      telegram_message_id
    )
    VALUES (?, ?, ?, ?)
  `).bind(
    id,
    admin.telegram_id,
    replyText,
    resultMessage.message_id
  ).run();

  const replyId = Number(inserted.meta.last_row_id);

  for (const media of files) {
    await c.env.DB.prepare(`
      INSERT INTO reply_media (
        reply_id,
        file_id,
        file_unique_id,
        file_name,
        mime_type,
        file_size,
        media_type
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(
      replyId,
      media.file_id,
      media.file_unique_id || null,
      media.file_name || file.name || null,
      media.mime_type || file.type || null,
      media.file_size || file.size,
      media.media_type
    ).run();
  }

  await audit(c.env.DB, admin.telegram_id, "media_reply", `message=${id}`);

  return jsonSuccess({
    reply_id: replyId,
    telegram_message_id: resultMessage.message_id,
  });
});

// --------------------------------------------------
// MEDIA VIEWER
// --------------------------------------------------

app.get("/api/media/:id", async (c) => {
  const admin = await requireAdmin(c.env.DB, c.req.raw);
  if (!admin) return jsonError("Unauthorized", 401);

  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return jsonError("Invalid ID");

  const media = await c.env.DB.prepare(`
    SELECT file_id, file_name, mime_type, media_type
    FROM media
    WHERE id = ?
  `).bind(id).first<any>();

  if (!media) return jsonError("Media not found", 404);

  const info = await telegramApi<{ file_path?: string }>(
    c.env,
    "getFile",
    { file_id: media.file_id }
  );

  const path = info.result?.file_path;

  if (!info.ok || !path) {
    return jsonError("Telegram file not found", 404);
  }

  const fileResponse = await fetch(
    `https://api.telegram.org/file/bot${c.env.TELEGRAM_BOT_TOKEN}/${path}`
  );

  if (!fileResponse.ok || !fileResponse.body) {
    return jsonError("File download failed", 502);
  }

  const headers = new Headers();

  headers.set(
    "Content-Type",
    media.mime_type || fileResponse.headers.get("Content-Type") || "application/octet-stream"
  );

  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cache-Control", "private, no-store");

  if (media.file_name) {
    const safeName = String(media.file_name).replace(/["\\\r\n]/g, "_");
    headers.set("Content-Disposition", `inline; filename="${safeName}"`);
  }

  return new Response(fileResponse.body, {
    status: 200,
    headers,
  });
});

// --------------------------------------------------
// USERS
// --------------------------------------------------

app.get("/api/users", async (c) => {
  const admin = await requireAdmin(c.env.DB, c.req.raw);
  if (!admin) return jsonError("Unauthorized", 401);

  const q = c.req.query("q");
  const limit = Math.min(Math.max(Number(c.req.query("limit") || 50), 1), 100);
  const offset = Math.max(Number(c.req.query("offset") || 0), 0);

  let sql = `
    SELECT
      u.*,
      COUNT(m.id) AS message_count,
      MAX(m.created_at) AS last_message_at
    FROM users u
    LEFT JOIN messages m ON m.user_id = u.id
  `;

  const values: unknown[] = [];

  if (q) {
    sql += `
      WHERE u.telegram_id LIKE ?
         OR u.username LIKE ?
         OR u.first_name LIKE ?
         OR u.last_name LIKE ?
    `;

    const term = `%${q}%`;
    values.push(term, term, term, term);
  }

  sql += `
    GROUP BY u.id
    ORDER BY u.id DESC
    LIMIT ? OFFSET ?
  `;

  values.push(limit, offset);

  const result = await c.env.DB.prepare(sql).bind(...values).all();

  const count = await c.env.DB.prepare(`
    SELECT COUNT(*) AS total FROM users
  `).first<any>();

  return jsonSuccess({
    users: result.results || [],
    total: count?.total || 0,
    limit,
    offset,
  });
});

app.get("/api/users/:id", async (c) => {
  const admin = await requireAdmin(c.env.DB, c.req.raw);
  if (!admin) return jsonError("Unauthorized", 401);

  const id = Number(c.req.param("id"));

  const user = await c.env.DB.prepare(`
    SELECT u.*, COUNT(m.id) AS message_count
    FROM users u
    LEFT JOIN messages m ON m.user_id = u.id
    WHERE u.id = ?
    GROUP BY u.id
  `).bind(id).first<any>();

  if (!user) return jsonError("User not found", 404);

  const messages = await c.env.DB.prepare(`
    SELECT id, message_type, text_content, caption, status, created_at
    FROM messages
    WHERE user_id = ?
    ORDER BY id DESC
    LIMIT 50
  `).bind(id).all();

  return jsonSuccess({
    user,
    messages: messages.results || [],
  });
});

app.patch("/api/users/:id/block", async (c) => {
  if (!checkOrigin(c.req.raw)) return jsonError("Invalid origin", 403);

  const admin = await requireAdmin(c.env.DB, c.req.raw);
  if (!admin) return jsonError("Unauthorized", 401);

  const id = Number(c.req.param("id"));

  const body = await c.req.json<{ blocked?: boolean }>().catch(() => ({}));

  if (!Number.isInteger(id) || typeof body.blocked !== "boolean") {
    return jsonError("Invalid request");
  }

  const result = await c.env.DB.prepare(`
    UPDATE users SET is_blocked = ?
    WHERE id = ?
  `).bind(body.blocked ? 1 : 0, id).run();

  if (!result.meta.changes) return jsonError("User not found", 404);

  await audit(
    c.env.DB,
    admin.telegram_id,
    body.blocked ? "user_block" : "user_unblock",
    `user_id=${id}`
  );

  return jsonSuccess();
});

// --------------------------------------------------
// ADMIN MANAGEMENT - OWNER ONLY
// --------------------------------------------------

app.get("/api/admins", async (c) => {
  const admin = await requireAdmin(c.env.DB, c.req.raw);
  if (!admin) return jsonError("Unauthorized", 401);
  if (!isOwner(admin)) return jsonError("Owner only", 403);

  const result = await c.env.DB.prepare(`
    SELECT telegram_id, role, is_active, created_at
    FROM admins
    ORDER BY role, created_at
  `).all();

  return jsonSuccess({ admins: result.results || [] });
});

app.post("/api/admins", async (c) => {
  if (!checkOrigin(c.req.raw)) return jsonError("Invalid origin", 403);

  const admin = await requireAdmin(c.env.DB, c.req.raw);
  if (!admin) return jsonError("Unauthorized", 401);
  if (!isOwner(admin)) return jsonError("Owner only", 403);

  const body = await c.req.json<{
    telegram_id?: string;
  }>().catch(() => ({}));

  const telegramId = String(body.telegram_id || "").trim();

  if (!/^\d{5,20}$/.test(telegramId)) {
    return jsonError("Telegram ID نامعتبر است.");
  }

  const exists = await c.env.DB.prepare(`
    SELECT telegram_id FROM admins WHERE telegram_id = ?
  `).bind(telegramId).first();

  if (exists) return jsonError("این مدیر قبلاً ثبت شده است.");

  await c.env.DB.prepare(`
    INSERT INTO admins (telegram_id, role, is_active)
    VALUES (?, 'admin', 1)
  `).bind(telegramId).run();

  await audit(c.env.DB, admin.telegram_id, "admin_add", telegramId);

  return jsonSuccess();
});

app.patch("/api/admins/:telegramId", async (c) => {
  if (!checkOrigin(c.req.raw)) return jsonError("Invalid origin", 403);

  const admin = await requireAdmin(c.env.DB, c.req.raw);
  if (!admin) return jsonError("Unauthorized", 401);
  if (!isOwner(admin)) return jsonError("Owner only", 403);

  const targetId = c.req.param("telegramId");

  if (targetId === admin.telegram_id) {
    return jsonError("تغییر وضعیت مالک اصلی مجاز نیست.");
  }

  const target = await c.env.DB.prepare(`
    SELECT telegram_id, role
    FROM admins
    WHERE telegram_id = ?
  `).bind(targetId).first<any>();

  if (!target) return jsonError("Admin not found", 404);

  if (target.role === "owner") {
    return jsonError("تغییر مالک اصلی مجاز نیست.");
  }

  const body = await c.req.json<{
    is_active?: boolean;
  }>().catch(() => ({}));

  if (typeof body.is_active !== "boolean") {
    return jsonError("Invalid request");
  }

  await c.env.DB.prepare(`
    UPDATE admins SET is_active = ?
    WHERE telegram_id = ? AND role != 'owner'
  `).bind(body.is_active ? 1 : 0, targetId).run();

  if (!body.is_active) {
    await c.env.DB.prepare(`
      DELETE FROM admin_sessions WHERE telegram_id = ?
    `).bind(targetId).run();
  }

  await audit(
    c.env.DB,
    admin.telegram_id,
    body.is_active ? "admin_activate" : "admin_deactivate",
    targetId
  );

  return jsonSuccess();
});

// --------------------------------------------------
// MANUAL PUBLICATION REGISTRATION
// NO AUTOMATIC CHANNEL PUBLISHING
// --------------------------------------------------

app.post("/api/messages/:id/register-publication", async (c) => {
  if (!checkOrigin(c.req.raw)) return jsonError("Invalid origin", 403);

  const admin = await requireAdmin(c.env.DB, c.req.raw);
  if (!admin) return jsonError("Unauthorized", 401);

  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return jsonError("Invalid ID");

  const message = await c.env.DB.prepare(`
    SELECT id FROM messages WHERE id = ?
  `).bind(id).first();

  if (!message) return jsonError("Message not found", 404);

  const existing = await c.env.DB.prepare(`
    SELECT post_number
    FROM published_posts
    WHERE message_id = ?
  `).bind(id).first<any>();

  if (existing) {
    return jsonSuccess({
      already_registered: true,
      post_number: existing.post_number,
    });
  }

  // The counter only moves forward. A number is never reused.
  await c.env.DB.batch([
    c.env.DB.prepare(`
      INSERT INTO post_counter (id, last_number)
      VALUES (1, 0)
      ON CONFLICT(id) DO NOTHING
    `),
    c.env.DB.prepare(`
      UPDATE post_counter
      SET last_number = last_number + 1
      WHERE id = 1
    `),
    c.env.DB.prepare(`
      INSERT INTO published_posts (post_number, message_id)
      SELECT last_number, ?
      FROM post_counter
      WHERE id = 1
        AND NOT EXISTS (
          SELECT 1 FROM published_posts WHERE message_id = ?
        )
    `).bind(id, id),
  ]);

  const publication = await c.env.DB.prepare(`
    SELECT post_number, published_at
    FROM published_posts
    WHERE message_id = ?
  `).bind(id).first<any>();

  if (!publication) {
    return jsonError("ثبت انتشار انجام نشد.", 500);
  }

  await audit(
    c.env.DB,
    admin.telegram_id,
    "manual_publication_registered",
    `message=${id}, post=${publication.post_number}`
  );

  return jsonSuccess({
    manual: true,
    post_number: publication.post_number,
    published_at: publication.published_at,
    note: "این عملیات فقط ثبت انتشار دستی است و چیزی به کانال ارسال نمی‌کند.",
  });
});

app.get("/api/publications", async (c) => {
  const admin = await requireAdmin(c.env.DB, c.req.raw);
  if (!admin) return jsonError("Unauthorized", 401);

  const result = await c.env.DB.prepare(`
    SELECT
      p.post_number,
      p.published_at,
      m.id AS message_id,
      m.text_content,
      m.caption,
      m.message_type,
      u.telegram_id,
      u.first_name,
      u.username
    FROM published_posts p
    JOIN messages m ON m.id = p.message_id
    JOIN users u ON u.id = m.user_id
    ORDER BY p.post_number DESC
    LIMIT 200
  `).all();

  return jsonSuccess({ publications: result.results || [] });
});

// --------------------------------------------------
// AUDIT LOGS
// --------------------------------------------------

app.get("/api/admin-logs", async (c) => {
  const admin = await requireAdmin(c.env.DB, c.req.raw);
  if (!admin) return jsonError("Unauthorized", 401);
  if (!isOwner(admin)) return jsonError("Owner only", 403);

  const limit = Math.min(Math.max(Number(c.req.query("limit") || 100), 1), 200);

  const result = await c.env.DB.prepare(`
    SELECT *
    FROM admin_logs
    ORDER BY id DESC
    LIMIT ?
  `).bind(limit).all();

  return jsonSuccess({ logs: result.results || [] });
});

// --------------------------------------------------
// EXPORT JSON / CSV
// --------------------------------------------------

function csvEscape(value: unknown) {
  const text = value === null || value === undefined ? "" : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

app.get("/api/export", async (c) => {
  const admin = await requireAdmin(c.env.DB, c.req.raw);
  if (!admin) return jsonError("Unauthorized", 401);
  if (!isOwner(admin)) return jsonError("Owner only", 403);

  const format = c.req.query("format") || "json";

  const [users, messages, media, replies, reviews, publications, admins, logs] =
    await Promise.all([
      c.env.DB.prepare("SELECT * FROM users ORDER BY id").all(),
      c.env.DB.prepare("SELECT * FROM messages ORDER BY id").all(),
      c.env.DB.prepare("SELECT * FROM media ORDER BY id").all(),
      c.env.DB.prepare("SELECT * FROM message_replies ORDER BY id").all(),
      c.env.DB.prepare("SELECT * FROM message_reviews ORDER BY id").all(),
      c.env.DB.prepare("SELECT * FROM published_posts ORDER BY post_number").all(),
      c.env.DB.prepare("SELECT * FROM admins ORDER BY id").all(),
      c.env.DB.prepare("SELECT * FROM admin_logs ORDER BY id").all(),
    ]);

  const data = {
    exported_at: new Date().toISOString(),
    users: users.results || [],
    messages: messages.results || [],
    media: media.results || [],
    replies: replies.results || [],
    reviews: reviews.results || [],
    publications: publications.results || [],
    admins: admins.results || [],
    admin_logs: logs.results || [],
  };

  await audit(c.env.DB, admin.telegram_id, "data_export", format);

  if (format === "json") {
    return new Response(JSON.stringify(data, null, 2), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": 'attachment; filename="havashi-backup.json"',
        "Cache-Control": "no-store",
      },
    });
  }

  if (format === "csv") {
    const rows = data.messages as any[];

    const columns = [
      "id",
      "user_id",
      "message_type",
      "text_content",
      "caption",
      "status",
      "telegram_message_id",
      "reply_to_post_number",
      "created_at",
    ];

    const csv = [
      columns.map(csvEscape).join(","),
      ...rows.map((row) =>
        columns.map((column) => csvEscape(row[column])).join(",")
      ),
    ].join("\r\n");

    return new Response("\uFEFF" + csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="havashi-messages.csv"',
        "Cache-Control": "no-store",
      },
    });
  }

  return jsonError("فرمت خروجی باید json یا csv باشد.");
});

// --------------------------------------------------
// REACT ROUTER FALLBACK
// --------------------------------------------------

app.get("*", async (c) => {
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
