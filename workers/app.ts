
import { Hono } from "hono";
import { createRequestHandler } from "react-router";

type Env = {
  DB: D1Database;
  TELEGRAM_WEBHOOK_SECRET?: string;
  TELEGRAM_BOT_TOKEN?: string;
};

type Admin = { telegram_id: string; role: "owner" | "admin"; is_active: number };
type TelegramFile = {
  file_id: string; file_unique_id?: string; file_name?: string;
  mime_type?: string; file_size?: number; media_type?: string;
};
type TelegramMessage = {
  message_id: number; from?: { id: number; first_name?: string; last_name?: string; username?: string };
  chat: { id: number }; text?: string; caption?: string; photo?: TelegramFile[];
  video?: TelegramFile; voice?: TelegramFile; audio?: TelegramFile; document?: TelegramFile;
  animation?: TelegramFile; video_note?: TelegramFile; sticker?: TelegramFile;
};
type TelegramUpdate = { update_id: number; message?: TelegramMessage };
type TelegramApiResult<T> = { ok: boolean; result?: T; description?: string };

const app = new Hono<{ Bindings: Env }>();
const COOKIE_NAME = "havashi_session";
const SESSION_DAYS = 1;
const LOGIN_CODE_MINUTES = 5;
const MAX_REPLY_LENGTH = 4096;
const MAX_MEDIA_SIZE = 20 * 1024 * 1024;
const OWNER_ID = "1172690221";

function jsonError(message: string, status = 400) {
  return Response.json({ success: false, error: message }, { status });
}
function jsonSuccess(data: Record<string, unknown> = {}) {
  return Response.json({ success: true, ...data });
}
function normalizeDigits(value: string) {
  return value.replace(/[۰-۹]/g, d => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٠-٩]/g, d => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
}
function randomCode() {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return String(100000 + (bytes[0] % 900000));
}
function randomId() { return crypto.randomUUID(); }
async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("");
}
function getCookie(request: Request, name: string) {
  const cookie = request.headers.get("Cookie") || "";
  const item = cookie.split(";").map(x => x.trim()).find(x => x.startsWith(name + "="));
  if (!item) return null;
  try { return decodeURIComponent(item.substring(name.length + 1)); } catch { return null; }
}
function setSessionCookie(token: string) {
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}`;
}
function clearSessionCookie() {
  return `${COOKIE_NAME}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
}
function checkOrigin(request: Request) {
  const origin = request.headers.get("Origin");
  if (origin) {
    try { return new URL(origin).origin === new URL(request.url).origin; } catch { return false; }
  }
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  return fetchSite === "same-origin" || fetchSite === "none";
}
async function telegramApi<T>(env: Env, method: string, body: unknown): Promise<TelegramApiResult<T>> {
  if (!env.TELEGRAM_BOT_TOKEN) throw new Error("Telegram bot token is not configured");
  const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  return await response.json() as TelegramApiResult<T>;
}
async function audit(db: D1Database, adminId: string, action: string, details?: string) {
  await db.prepare("INSERT INTO admin_logs (admin_telegram_id, action, details) VALUES (?, ?, ?)")
    .bind(adminId, action, details || null).run();
}
async function getAdmin(db: D1Database, request: Request): Promise<Admin | null> {
  const token = getCookie(request, COOKIE_NAME);
  if (!token) return null;
  return await db.prepare(`
    SELECT a.telegram_id, a.role, a.is_active
    FROM admin_sessions s JOIN admins a ON a.telegram_id=s.telegram_id
    WHERE s.id=? AND s.expires_at>datetime('now') AND a.is_active=1 LIMIT 1
  `).bind(token).first<Admin>() || null;
}
async function requireAdmin(db: D1Database, request: Request) { return getAdmin(db, request); }
function isOwner(admin: Admin) { return admin.role === "owner"; }
async function getUserByMessage(db: D1Database, messageId: number) {
  return db.prepare(`
    SELECT m.id,m.user_id,m.status,m.telegram_message_id,u.telegram_id,u.first_name,u.username,u.is_blocked
    FROM messages m JOIN users u ON u.id=m.user_id WHERE m.id=?
  `).bind(messageId).first<any>();
}
function extractFiles(message: TelegramMessage) {
  const files: TelegramFile[] = [];
  if (message.photo?.length) files.push({ ...message.photo[message.photo.length - 1], media_type: "photo" });
  const types: Array<[keyof TelegramMessage, string]> = [
    ["video","video"],["voice","voice"],["audio","audio"],["document","document"],
    ["animation","animation"],["video_note","video_note"],["sticker","sticker"],
  ];
  for (const [key,type] of types) {
    const file = message[key] as TelegramFile | undefined;
    if (file?.file_id) files.push({ ...file, media_type: type });
  }
  return files;
}
function parseReplyNumber(value: string) {
  const normalized = normalizeDigits(value);
  const match = normalized.match(/^\s*جواب\s+(\d+)(?:\s|$)/i);
  return match ? Number(match[1]) : null;
}
async function sendLoginCode(env: Env, telegramId: number, code: string) {
  return telegramApi(env, "sendMessage", {
    chat_id: telegramId,
    text: `کد ورود به پنل حواشی:\n\n${code}\n\nاین کد تا ${LOGIN_CODE_MINUTES} دقیقه معتبر است.`,
  });
}
function reputationLevel(points: number) {
  if (points >= 500) return "سفیر حواشی";
  if (points >= 300) return "خبرنگار ویژه";
  if (points >= 200) return "خبرنگار فعال";
  if (points >= 100) return "خبرنگار حواشی";
  return "همراه حواشی";
}
function milestoneTitle(points: number) {
  if (points >= 500) return "سفیر حواشی";
  if (points >= 300) return "خبرنگار ویژه";
  if (points >= 200) return "خبرنگار فعال";
  return "خبرنگار حواشی";
}

async function checkTelegramMessageCooldown(db: D1Database, telegramId: string) {
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS telegram_message_limits (
      telegram_id TEXT PRIMARY KEY,
      next_allowed_at INTEGER NOT NULL,
      last_notice_at INTEGER
    )
  `).run();

  const claim = await db.prepare(`
    INSERT INTO telegram_message_limits (telegram_id, next_allowed_at, last_notice_at)
    VALUES (?, unixepoch() + 10, NULL)
    ON CONFLICT(telegram_id) DO UPDATE SET
      next_allowed_at = unixepoch() + 10
    WHERE telegram_message_limits.next_allowed_at <= unixepoch()
  `).bind(telegramId).run();

  if (claim.meta.changes > 0) return { allowed: true, remaining: 0, shouldNotify: false };

  const limit = await db.prepare(`
    SELECT next_allowed_at, last_notice_at FROM telegram_message_limits WHERE telegram_id=?
  `).bind(telegramId).first<any>();
  const now = Math.floor(Date.now() / 1000);
  const remaining = Math.max(1, Number(limit?.next_allowed_at || now + 10) - now);
  const shouldNotify = !limit?.last_notice_at || Number(limit.last_notice_at) <= now - 10;

  if (shouldNotify) {
    await db.prepare(`
      UPDATE telegram_message_limits SET last_notice_at=? WHERE telegram_id=?
    `).bind(now, telegramId).run();
  }

  return { allowed: false, remaining, shouldNotify };
}

async function handleTelegramMessage(env: Env, message: TelegramMessage, updateId: number) {
  const db = env.DB;
  const alreadyStored = await db.prepare("SELECT id FROM messages WHERE telegram_update_id=? LIMIT 1")
    .bind(updateId).first();
  if (alreadyStored) return;
  const sender = message.from;
  if (!sender) return;

  await db.prepare(`
    INSERT INTO users (telegram_id,first_name,last_name,username) VALUES (?,?,?,?)
    ON CONFLICT(telegram_id) DO UPDATE SET first_name=excluded.first_name,last_name=excluded.last_name,username=excluded.username
  `).bind(String(sender.id), sender.first_name || null, sender.last_name || null, sender.username || null).run();

  const user = await db.prepare("SELECT id,is_blocked FROM users WHERE telegram_id=?")
    .bind(String(sender.id)).first<any>();
  if (!user || user.is_blocked) return;

  const text = message.text || "";
  if (normalizeDigits(text).trim() === "/login") {
    const admin = await db.prepare("SELECT telegram_id FROM admins WHERE telegram_id=? AND is_active=1")
      .bind(String(sender.id)).first();
    if (!admin) {
      await telegramApi(env, "sendMessage", { chat_id: sender.id, text: "شما اجازه ورود به پنل حواشی را ندارید." });
      return;
    }
    const code = randomCode();
    const hash = await sha256(code);
    const expires = new Date(Date.now() + LOGIN_CODE_MINUTES * 60000).toISOString();
    await db.prepare(`
      INSERT INTO login_codes (telegram_id,code_hash,expires_at,attempts) VALUES (?,?,?,0)
      ON CONFLICT(telegram_id) DO UPDATE SET code_hash=excluded.code_hash,expires_at=excluded.expires_at,attempts=0,created_at=CURRENT_TIMESTAMP
    `).bind(String(sender.id), hash, expires).run();
    const sent = await sendLoginCode(env, sender.id, code);
    if (!sent.ok) throw new Error(sent.description || "Could not send login code");
    return;
  }

  const command = normalizeDigits(text).trim().split(/\s+/)[0].toLowerCase();
  if (command === "/start") {
    await telegramApi(env, "sendMessage", {
      chat_id: sender.id,
      text: "👋 به حواشی خوش اومدی!\n\nاینجا هر خبر می‌تونه شروع یک اتفاق مهم باشه؛ از یک عکس و ویدئوی ساده تا گزارشی که شاید مسیر یک ماجرا رو تغییر بده.\n\n📩 خبرها، تصاویر و گزارش‌هات رو همین‌جا برامون بفرست.\n\n⭐ گزارش‌های ارزشمند امتیاز می‌گیرن، افتخار کسب می‌کنن و تو رو در مسیر تبدیل‌شدن به یکی از خبرنگاران برتر حواشی قرار می‌دن.\n\n🏆 اینجا کیفیت گزارش توئه که تفاوت ایجاد می‌کنه!\n\nحواشی؛ صدای اتفاقاتی که نباید نادیده گرفته بشن.",
      reply_markup: { keyboard: [[{ text: "⭐ امتیاز من" }]], resize_keyboard: true }
    });
    return;
  }
  if (command === "/score" || text.trim() === "⭐ امتیاز من" || text.trim() === "امتیاز من") {
    const profile = await db.prepare(`
      SELECT COALESCE(SUM(score),0) AS total_score, COUNT(*) AS scored_messages
      FROM message_scores WHERE user_id=?
    `).bind(user.id).first<any>();
    const level = reputationLevel(Number(profile?.total_score || 0));
    const badges = await db.prepare("SELECT title FROM user_badges WHERE user_id=? ORDER BY awarded_at DESC")
      .bind(user.id).all();
    const badgeText = (badges.results || []).length
      ? (badges.results as any[]).map(x => `🏅 ${x.title}`).join("\n")
      : "هنوز نشانی دریافت نکردی.";
    await telegramApi(env, "sendMessage", {
      chat_id: sender.id,
      text: `⭐ امتیاز کل: ${profile?.total_score || 0}\n🎖 سطح: ${level}\n📰 گزارش‌های امتیازگرفته: ${profile?.scored_messages || 0}\n\nنشان‌ها:\n${badgeText}`
    });
    return;
  }

  const cooldown = await checkTelegramMessageCooldown(db, String(sender.id));
  if (!cooldown.allowed) {
    if (cooldown.shouldNotify) {
      await telegramApi(env, "sendMessage", {
        chat_id: sender.id,
        text: `برای ارسال پیام بعدی لطفاً ${cooldown.remaining} ثانیه صبر کن. هر کاربر می‌تواند هر ۱۰ ثانیه یک پیام ارسال کند.`,
      });
    }
    return;
  }

  const files = extractFiles(message);
  const sourceText = message.text || message.caption || "";
  const replyNumber = parseReplyNumber(sourceText);
  let status = "new";
  if (replyNumber !== null) {
    const exists = await db.prepare("SELECT post_number FROM published_posts WHERE post_number=?")
      .bind(replyNumber).first();
    if (!exists) status = "needs_review";
  }
  const messageType = files[0]?.media_type || "text";
  const inserted = await db.prepare(`
    INSERT INTO messages (user_id,message_type,text_content,caption,status,telegram_message_id,reply_to_post_number,telegram_update_id)
    VALUES (?,?,?,?,?,?,?,?)
  `).bind(user.id, messageType, message.text || null, message.caption || null, status,
    message.message_id, replyNumber, updateId).run();
  const messageId = Number(inserted.meta.last_row_id);
  for (const file of files) {
    await db.prepare(`
      INSERT INTO media (message_id,file_id,file_unique_id,file_name,mime_type,file_size,media_type)
      VALUES (?,?,?,?,?,?,?)
    `).bind(messageId,file.file_id,file.file_unique_id||null,file.file_name||null,
      file.mime_type||null,file.file_size||null,file.media_type||"document").run();
  }
}

// Webhook idempotency
app.post("/api/telegram/webhook", async c => {
  const secret = c.req.header("X-Telegram-Bot-Api-Secret-Token");
  if (!c.env.TELEGRAM_WEBHOOK_SECRET || secret !== c.env.TELEGRAM_WEBHOOK_SECRET) return jsonError("Unauthorized",401);
  let update: TelegramUpdate;
  try { update = await c.req.json<TelegramUpdate>(); } catch { return jsonError("Invalid JSON"); }
  if (!Number.isInteger(update.update_id)) return jsonError("Invalid update_id");
  const db = c.env.DB;
  await db.prepare(`
    INSERT INTO telegram_updates(update_id,status) VALUES (?,'received') ON CONFLICT(update_id) DO NOTHING
  `).bind(update.update_id).run();
  const claim = await db.prepare(`
    UPDATE telegram_updates SET status='processing',claimed_at=CURRENT_TIMESTAMP,error=NULL
    WHERE update_id=? AND (
      status IN ('received','failed') OR
      (status='processing' AND claimed_at < datetime('now','-5 minutes'))
    )
  `).bind(update.update_id).run();
  if (!claim.meta.changes) return jsonSuccess({ duplicate: true });
  try {
    if (update.message) await handleTelegramMessage(c.env, update.message, update.update_id);
    await db.prepare("UPDATE telegram_updates SET status='processed',processed_at=CURRENT_TIMESTAMP,error=NULL WHERE update_id=?")
      .bind(update.update_id).run();
    return jsonSuccess();
  } catch (error) {
    await db.prepare("UPDATE telegram_updates SET status='failed',error=? WHERE update_id=?")
      .bind(error instanceof Error ? error.message.slice(0,1000) : String(error).slice(0,1000), update.update_id).run();
    return jsonError("Webhook processing failed",500);
  }
});

// Authentication
app.post("/api/auth/login", async c => {
  if (!checkOrigin(c.req.raw)) return jsonError("Invalid origin", 403);

  const body = await c.req.json<{telegram_id?:string;code?:string}>().catch(()=>({}));
  const telegramId = normalizeDigits(String(body.telegram_id||"").trim());
  const code = normalizeDigits(String(body.code||"").trim());

  if (!/^\d{5,20}$/.test(telegramId) || !/^\d{6}$/.test(code))
    return jsonError("شناسه تلگرام یا کد ورود نامعتبر است.");

  const admin = await c.env.DB.prepare(
    "SELECT telegram_id,role FROM admins WHERE telegram_id=? AND is_active=1"
  ).bind(telegramId).first<any>();

  if (!admin) return jsonError("دسترسی مجاز نیست.",403);

  const login = await c.env.DB.prepare(
    "SELECT code_hash,expires_at,attempts FROM login_codes WHERE telegram_id=?"
  ).bind(telegramId).first<any>();

  if (!login) return jsonError("کد ورود پیدا نشد.");

  if (login.attempts >= 5 || new Date(login.expires_at).getTime() < Date.now()) {
    await c.env.DB.prepare("DELETE FROM login_codes WHERE telegram_id=?")
      .bind(telegramId).run();
    return jsonError("کد منقضی شده است. دوباره /login بفرستید.");
  }

  const hash = await sha256(code);

  if (hash !== login.code_hash) {
    await c.env.DB.prepare(
      "UPDATE login_codes SET attempts=attempts+1 WHERE telegram_id=? AND attempts<5"
    ).bind(telegramId).run();
    return jsonError("کد ورود اشتباه است.");
  }

  const consumed = await c.env.DB.prepare(
    "DELETE FROM login_codes WHERE telegram_id=? AND code_hash=?"
  ).bind(telegramId, login.code_hash).run();

  if (!consumed.meta.changes) return jsonError("کد قبلاً استفاده شده است.");

  const sessionId = randomId();
  const expiry = new Date(Date.now()+SESSION_DAYS*86400000).toISOString();

  await c.env.DB.prepare(
    "INSERT INTO admin_sessions(id,telegram_id,expires_at) VALUES (?,?,?)"
  ).bind(sessionId,telegramId,expiry).run();

  await audit(c.env.DB,telegramId,"login","ورود به پنل");

  return new Response(JSON.stringify({
    success: true,
    admin: { telegram_id: telegramId, role: admin.role }
  }), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Set-Cookie": setSessionCookie(sessionId),
      "Cache-Control": "no-store"
    }
  });
});

app.get("/api/auth/me", async c => {
  const admin=await requireAdmin(c.env.DB,c.req.raw);
  if(!admin) return jsonError("Unauthorized",401);
  return jsonSuccess({admin});
});

app.post("/api/auth/logout", async c => {
  if (!checkOrigin(c.req.raw)) return jsonError("Invalid origin",403);

  const token = getCookie(c.req.raw,COOKIE_NAME);

  if (token) {
    await c.env.DB.prepare("DELETE FROM admin_sessions WHERE id=?")
      .bind(token).run();
  }

  return new Response(JSON.stringify({success:true}), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Set-Cookie": clearSessionCookie(),
      "Cache-Control": "no-store"
    }
  });
});

// Inbox - grouped media loading to avoid sequential per-message database queries
app.get("/api/messages",async c=>{
  const admin=await requireAdmin(c.env.DB,c.req.raw);
  if(!admin)return jsonError("Unauthorized",401);

  const status=c.req.query("status");
  const search=c.req.query("q");
  const from=c.req.query("from");
  const to=c.req.query("to");
  const userId=c.req.query("user_id");
  const limit=Math.min(Math.max(Number(c.req.query("limit")||50),1),100);
  const offset=Math.max(Number(c.req.query("offset")||0),0);

  let where=" WHERE 1=1";
  const values:unknown[]=[];
  if(status){where+=" AND m.status=?";values.push(status);}
  if(userId){where+=" AND m.user_id=?";values.push(Number(userId));}
  if(search){
    where+=" AND (m.text_content LIKE ? OR m.caption LIKE ? OR u.username LIKE ? OR u.first_name LIKE ? OR u.last_name LIKE ? OR u.telegram_id LIKE ?)";
    const term=`%${search}%`;
    values.push(term,term,term,term,term,term);
  }
  if(from){where+=" AND datetime(m.created_at)>=datetime(?)";values.push(from);}
  if(to){where+=" AND datetime(m.created_at)<=datetime(?)";values.push(to);}

  const messageSql=`
    SELECT m.*,u.telegram_id,u.first_name,u.last_name,u.username,u.is_blocked,
      (SELECT COUNT(*) FROM message_replies r WHERE r.original_message_id=m.id) reply_count,
      (SELECT COUNT(*) FROM media x WHERE x.message_id=m.id) media_count
    FROM messages m
    JOIN users u ON u.id=m.user_id
    ${where}
    ORDER BY m.id DESC
    LIMIT ? OFFSET ?
  `;

  const [result,total,statusCounts,latest]=await Promise.all([
    c.env.DB.prepare(messageSql).bind(...values,limit,offset).all(),
    c.env.DB.prepare(`SELECT COUNT(*) total FROM messages m JOIN users u ON u.id=m.user_id ${where}`)
      .bind(...values).first<any>(),
    c.env.DB.prepare(`
      SELECT
        SUM(CASE WHEN status='new' THEN 1 ELSE 0 END) AS new,
        SUM(CASE WHEN status='read' THEN 1 ELSE 0 END) AS read,
        SUM(CASE WHEN status='needs_review' THEN 1 ELSE 0 END) AS needs_review,
        SUM(CASE WHEN status='archived' THEN 1 ELSE 0 END) AS archived
      FROM messages
    `).first<any>(),
    c.env.DB.prepare("SELECT COALESCE(MAX(id),0) AS latest_message_id FROM messages").first<any>()
  ]);

  const messages=(result.results||[]) as any[];
  if(messages.length){
    const ids=messages.map(item=>item.id);
    const marks=ids.map(()=>"?").join(",");
    const mediaResult=await c.env.DB.prepare(`
      SELECT id,message_id,file_name,mime_type,file_size,media_type
      FROM media
      WHERE message_id IN (${marks})
      ORDER BY id ASC
    `).bind(...ids).all();

    const mediaByMessage=new Map<number,any[]>();
    for(const item of (mediaResult.results||[]) as any[]){
      const list=mediaByMessage.get(item.message_id)||[];
      list.push(item);
      mediaByMessage.set(item.message_id,list);
    }
    for(const message of messages){
      message.media=mediaByMessage.get(message.id)||[];
    }
  }

  return jsonSuccess({
    messages,
    limit,
    offset,
    total:total?.total||0,
    status_counts:{new:statusCounts?.new||0,read:statusCounts?.read||0,needs_review:statusCounts?.needs_review||0,archived:statusCounts?.archived||0},
    latest_message_id:latest?.latest_message_id||0,
    has_more:messages.length===limit
  });
});

app.get("/api/messages/:id",async c=>{
  const admin=await requireAdmin(c.env.DB,c.req.raw);if(!admin)return jsonError("Unauthorized",401);
  const id=Number(c.req.param("id"));if(!Number.isInteger(id)||id<1)return jsonError("Invalid ID");
  const message=await c.env.DB.prepare("SELECT m.*,u.telegram_id,u.first_name,u.last_name,u.username,u.is_blocked FROM messages m JOIN users u ON u.id=m.user_id WHERE m.id=?").bind(id).first<any>();
  if(!message)return jsonError("Message not found",404);
  const [media,replies,reviews,publication]=await Promise.all([
    c.env.DB.prepare("SELECT id,file_name,mime_type,file_size,media_type FROM media WHERE message_id=?").bind(id).all(),
    c.env.DB.prepare("SELECT r.*,a.role FROM message_replies r LEFT JOIN admins a ON a.telegram_id=r.admin_telegram_id WHERE r.original_message_id=? ORDER BY r.id ASC").bind(id).all(),
    c.env.DB.prepare("SELECT * FROM message_reviews WHERE message_id=? ORDER BY id DESC").bind(id).all(),
    c.env.DB.prepare("SELECT post_number,published_at FROM published_posts WHERE message_id=?").bind(id).first(),
  ]);
  const replyIds=(replies.results||[]).map((r:any)=>r.id);
  let replyMedia:any[]=[];
  if(replyIds.length){
    const placeholders=replyIds.map(()=>"?").join(",");
    const found=await c.env.DB.prepare(`SELECT id,reply_id,file_name,mime_type,file_size,media_type FROM reply_media WHERE reply_id IN (${placeholders}) ORDER BY id`).bind(...replyIds).all();
    replyMedia=(found.results||[]) as any[];
  }
  for(const reply of replies.results as any[]||[]) reply.media=replyMedia.filter(x=>x.reply_id===reply.id);
  return jsonSuccess({message,media:media.results||[],replies:replies.results||[],reviews:reviews.results||[],publication:publication||null});
});

app.patch("/api/messages/:id/status",async c=>{
  if(!checkOrigin(c.req.raw))return jsonError("Invalid origin",403);
  const admin=await requireAdmin(c.env.DB,c.req.raw);if(!admin)return jsonError("Unauthorized",401);
  const id=Number(c.req.param("id")),body=await c.req.json<{status?:string}>().catch(()=>({}));
  if(!Number.isInteger(id)||!["new","read","archived","needs_review"].includes(body.status||""))return jsonError("Invalid status or ID");
  const r=await c.env.DB.prepare("UPDATE messages SET status=? WHERE id=?").bind(body.status,id).run();
  if(!r.meta.changes)return jsonError("Message not found",404);
  await audit(c.env.DB,admin.telegram_id,"message_status",`${id}: ${body.status}`);return jsonSuccess();
});

app.post("/api/messages/:id/review",async c=>{
  if(!checkOrigin(c.req.raw))return jsonError("Invalid origin",403);
  const admin=await requireAdmin(c.env.DB,c.req.raw);if(!admin)return jsonError("Unauthorized",401);
  const id=Number(c.req.param("id")),body=await c.req.json<{decision?:string;note?:string}>().catch(()=>({}));
  const decision=body.decision;
  if(!Number.isInteger(id)||!["approved","rejected","needs_review"].includes(decision||""))return jsonError("Invalid review");
  const exists=await c.env.DB.prepare("SELECT id FROM messages WHERE id=?").bind(id).first();if(!exists)return jsonError("Message not found",404);
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO message_reviews(message_id,admin_telegram_id,decision,note) VALUES (?,?,?,?)")
      .bind(id,admin.telegram_id,decision,String(body.note||"").slice(0,2000)||null),
    c.env.DB.prepare("UPDATE messages SET status=?,reviewed_at=CURRENT_TIMESTAMP,reviewed_by=? WHERE id=?")
      .bind(decision==="approved"?"read":decision==="rejected"?"archived":"needs_review",admin.telegram_id,id),
  ]);
  await audit(c.env.DB,admin.telegram_id,"message_review",`${id}: ${decision}`);return jsonSuccess();
});

// Text and media replies
app.post("/api/messages/:id/reply",async c=>{
  if(!checkOrigin(c.req.raw))return jsonError("Invalid origin",403);
  const admin=await requireAdmin(c.env.DB,c.req.raw);if(!admin)return jsonError("Unauthorized",401);
  const id=Number(c.req.param("id")),body=await c.req.json<{text?:string}>().catch(()=>({}));
  const text=String(body.text||"").trim();if(!Number.isInteger(id)||!text||text.length>MAX_REPLY_LENGTH)return jsonError("متن پاسخ نامعتبر است.");
  const message=await getUserByMessage(c.env.DB,id);if(!message)return jsonError("Message not found",404);if(message.is_blocked)return jsonError("این کاربر مسدود شده است.");
  const sent=await telegramApi<TelegramMessage>(c.env,"sendMessage",{chat_id:message.telegram_id,text});
  if(!sent.ok||!sent.result)return jsonError(sent.description||"ارسال پاسخ ناموفق بود.",502);
  const inserted=await c.env.DB.prepare("INSERT INTO message_replies(original_message_id,admin_telegram_id,reply_text,telegram_message_id) VALUES (?,?,?,?)")
    .bind(id,admin.telegram_id,text,sent.result.message_id).run();
  await audit(c.env.DB,admin.telegram_id,"text_reply",`message=${id}`);
  return jsonSuccess({reply_id:inserted.meta.last_row_id,telegram_message_id:sent.result.message_id});
});

app.post("/api/messages/:id/reply-media",async c=>{
  if(!checkOrigin(c.req.raw))return jsonError("Invalid origin",403);
  const admin=await requireAdmin(c.env.DB,c.req.raw);if(!admin)return jsonError("Unauthorized",401);
  if(!c.env.TELEGRAM_BOT_TOKEN)return jsonError("Telegram bot token is not configured",500);
  const id=Number(c.req.param("id"));if(!Number.isInteger(id))return jsonError("Invalid ID");
  const message=await getUserByMessage(c.env.DB,id);if(!message)return jsonError("Message not found",404);if(message.is_blocked)return jsonError("این کاربر مسدود شده است.");
  let form:FormData;try{form=await c.req.formData();}catch{return jsonError("فرم رسانه معتبر نیست.");}
  const file=form.get("file"),caption=String(form.get("caption")||"").slice(0,1024),kind=String(form.get("media_type")||"document");
  if(!(file instanceof File))return jsonError("فایل انتخاب نشده است.");
  if(file.size===0||file.size>MAX_MEDIA_SIZE)return jsonError("حجم فایل نامعتبر است. حداکثر ۲۰ مگابایت.");
  if(!["photo","video","document","audio","voice"].includes(kind))return jsonError("نوع رسانه پشتیبانی نمی‌شود.");
  const method=`send${kind[0].toUpperCase()}${kind.slice(1)}`;
  const telegramForm=new FormData();telegramForm.set("chat_id",message.telegram_id);telegramForm.set(kind,file,file.name);
  if(caption&&kind!=="voice")telegramForm.set("caption",caption);
  const response=await fetch(`https://api.telegram.org/bot${c.env.TELEGRAM_BOT_TOKEN}/${method}`,{method:"POST",body:telegramForm});
  const sent=await response.json() as TelegramApiResult<TelegramMessage>;
  if(!sent.ok||!sent.result)return jsonError(sent.description||"ارسال رسانه ناموفق بود.",502);
  const resultMessage=sent.result,files=extractFiles(resultMessage);
  const inserted=await c.env.DB.prepare("INSERT INTO message_replies(original_message_id,admin_telegram_id,reply_text,telegram_message_id) VALUES (?,?,?,?)")
    .bind(id,admin.telegram_id,caption||"",resultMessage.message_id).run();
  const replyId=Number(inserted.meta.last_row_id);
  for(const media of files){
    await c.env.DB.prepare("INSERT INTO reply_media(reply_id,file_id,file_unique_id,file_name,mime_type,file_size,media_type) VALUES (?,?,?,?,?,?,?)")
      .bind(replyId,media.file_id,media.file_unique_id||null,media.file_name||file.name||null,media.mime_type||file.type||null,media.file_size||file.size,media.media_type||kind).run();
  }
  await audit(c.env.DB,admin.telegram_id,"media_reply",`message=${id}`);
  return jsonSuccess({reply_id:replyId,telegram_message_id:resultMessage.message_id});
});

// Protected Telegram media streaming
async function streamTelegramFile(env:Env,fileId:string,mime:string|null,name:string|null){
  const info=await telegramApi<{file_path?:string}>(env,"getFile",{file_id:fileId});
  const path=info.result?.file_path;
  if(!info.ok||!path) return jsonError("Telegram file not found",404);
  const response=await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${path}`);
  if(!response.ok||!response.body)return jsonError("File download failed",502);
  const headers=new Headers();
  headers.set("Content-Type",mime||response.headers.get("Content-Type")||"application/octet-stream");
  headers.set("X-Content-Type-Options","nosniff");headers.set("Cache-Control","private,no-store");
  if(name){const safe=String(name).replace(/["\\\r\n]/g,"_");headers.set("Content-Disposition",`inline; filename="${safe}"`);}
  return new Response(response.body,{status:200,headers});
}

app.get("/api/media/:id",async c=>{
  const admin=await requireAdmin(c.env.DB,c.req.raw);if(!admin)return jsonError("Unauthorized",401);
  const id=Number(c.req.param("id"));if(!Number.isInteger(id))return jsonError("Invalid ID");
  const media=await c.env.DB.prepare("SELECT file_id,file_name,mime_type FROM media WHERE id=?").bind(id).first<any>();
  if(!media)return jsonError("Media not found",404);
  return streamTelegramFile(c.env,media.file_id,media.mime_type,media.file_name);
});

app.get("/api/reply-media/:id",async c=>{
  const admin=await requireAdmin(c.env.DB,c.req.raw);if(!admin)return jsonError("Unauthorized",401);
  const id=Number(c.req.param("id"));if(!Number.isInteger(id))return jsonError("Invalid ID");
  const media=await c.env.DB.prepare("SELECT file_id,file_name,mime_type FROM reply_media WHERE id=?").bind(id).first<any>();
  if(!media)return jsonError("Media not found",404);
  return streamTelegramFile(c.env,media.file_id,media.mime_type,media.file_name);
});

// Users
app.get("/api/users",async c=>{
  const admin=await requireAdmin(c.env.DB,c.req.raw);if(!admin)return jsonError("Unauthorized",401);
  const q=c.req.query("q"),limit=Math.min(Math.max(Number(c.req.query("limit")||50),1),100),offset=Math.max(Number(c.req.query("offset")||0),0);
  let sql=`SELECT u.*,COUNT(m.id) message_count,MAX(m.created_at) last_message_at FROM users u LEFT JOIN messages m ON m.user_id=u.id`;
  const values:unknown[]=[];if(q){sql+=" WHERE u.telegram_id LIKE ? OR u.username LIKE ? OR u.first_name LIKE ? OR u.last_name LIKE ?";const t=`%${q}%`;values.push(t,t,t,t);}
  sql+=" GROUP BY u.id ORDER BY u.id DESC LIMIT ? OFFSET ?";values.push(limit,offset);
  const [result,count]=await Promise.all([c.env.DB.prepare(sql).bind(...values).all(),c.env.DB.prepare("SELECT COUNT(*) total FROM users").first<any>()]);
  return jsonSuccess({users:result.results||[],total:count?.total||0,limit,offset});
});
// Mark all new messages in a conversation as read when an administrator opens it.
app.post("/api/users/:id/mark-read",async c=>{
  if(!checkOrigin(c.req.raw))return jsonError("Invalid origin",403);
  const admin=await requireAdmin(c.env.DB,c.req.raw);
  if(!admin)return jsonError("Unauthorized",401);

  const userId=Number(c.req.param("id"));
  if(!Number.isInteger(userId)||userId<1)return jsonError("Invalid user ID");
  const user=await c.env.DB.prepare("SELECT id FROM users WHERE id=?").bind(userId).first();
  if(!user)return jsonError("User not found",404);

  const result=await c.env.DB.prepare(
    "UPDATE messages SET status='read' WHERE user_id=? AND status='new'"
  ).bind(userId).run();

  if(result.meta.changes>0){
    await audit(c.env.DB,admin.telegram_id,"conversation_mark_read",`${userId}: ${result.meta.changes} messages`);
  }
  return jsonSuccess({updated:result.meta.changes||0});
});

// Complete conversation for one user with batched D1 queries
app.get("/api/users/:id/conversation",async c=>{
  const admin=await requireAdmin(c.env.DB,c.req.raw);
  if(!admin)return jsonError("Unauthorized",401);

  const userId=Number(c.req.param("id"));
  if(!Number.isInteger(userId)||userId<1)return jsonError("Invalid user ID");

  // Fetch the user and message history together.
  const [userResult,messageResult]=await c.env.DB.batch([
    c.env.DB.prepare(
      "SELECT id,telegram_id,first_name,last_name,username,is_blocked FROM users WHERE id=?"
    ).bind(userId),
    c.env.DB.prepare(`
      SELECT m.*,u.telegram_id,u.first_name,u.last_name,u.username,u.is_blocked,
        (SELECT score FROM message_scores ms WHERE ms.message_id=m.id) AS reputation_score,
        (SELECT decision FROM message_scores ms WHERE ms.message_id=m.id) AS reputation_decision
      FROM messages m
      JOIN users u ON u.id=m.user_id
      WHERE m.user_id=?
      ORDER BY m.id DESC
      LIMIT 400
    `).bind(userId)
  ]);

  const user=((userResult.results||[]) as any[])[0]||null;
  if(!user)return jsonError("User not found",404);

  // Fetch the newest 400 messages, then restore chronological order for the UI.
  const messages=((messageResult.results||[]) as any[]).slice().reverse();
  if(messages.length===0)return jsonSuccess({user,conversation:[]});

  const messageIds=messages.map(m=>m.id);
  const messageMarks=messageIds.map(()=>"?").join(",");

  // One D1 batch retrieves all related records.
  const [mediaResult,repliesResult,reviewsResult,publicationResult]=await c.env.DB.batch([
    c.env.DB.prepare(`
      SELECT id,message_id,file_name,mime_type,file_size,media_type
      FROM media
      WHERE message_id IN (${messageMarks})
      ORDER BY id ASC
    `).bind(...messageIds),

    c.env.DB.prepare(`
      SELECT r.*,a.role
      FROM message_replies r
      LEFT JOIN admins a ON a.telegram_id=r.admin_telegram_id
      WHERE r.original_message_id IN (${messageMarks})
      ORDER BY r.id ASC
    `).bind(...messageIds),

    c.env.DB.prepare(`
      SELECT *
      FROM message_reviews
      WHERE message_id IN (${messageMarks})
      ORDER BY id ASC
    `).bind(...messageIds),

    c.env.DB.prepare(`
      SELECT post_number,message_id,published_at
      FROM published_posts
      WHERE message_id IN (${messageMarks})
    `).bind(...messageIds)
  ]);

  const media=(mediaResult.results||[]) as any[];
  const replies=(repliesResult.results||[]) as any[];
  const reviews=(reviewsResult.results||[]) as any[];
  const publications=(publicationResult.results||[]) as any[];

  const replyIds=replies.map(r=>r.id);
  let replyMedia:any[]=[];

  if(replyIds.length){
    const replyMarks=replyIds.map(()=>"?").join(",");
    const replyMediaResult=await c.env.DB.prepare(`
      SELECT id,reply_id,file_name,mime_type,file_size,media_type
      FROM reply_media
      WHERE reply_id IN (${replyMarks})
      ORDER BY id ASC
    `).bind(...replyIds).all();

    replyMedia=(replyMediaResult.results||[]) as any[];
  }

  // Group related records once instead of repeatedly filtering every array.
  const mediaByMessage=new Map<number,any[]>();
  for(const item of media){
    const list=mediaByMessage.get(item.message_id)||[];
    list.push(item);
    mediaByMessage.set(item.message_id,list);
  }

  const repliesByMessage=new Map<number,any[]>();
  for(const reply of replies){
    const list=repliesByMessage.get(reply.original_message_id)||[];
    list.push(reply);
    repliesByMessage.set(reply.original_message_id,list);
  }

  const replyMediaByReply=new Map<number,any[]>();
  for(const item of replyMedia){
    const list=replyMediaByReply.get(item.reply_id)||[];
    list.push(item);
    replyMediaByReply.set(item.reply_id,list);
  }

  const reviewsByMessage=new Map<number,any[]>();
  for(const review of reviews){
    const list=reviewsByMessage.get(review.message_id)||[];
    list.push(review);
    reviewsByMessage.set(review.message_id,list);
  }

  const publicationByMessage=new Map<number,any>();
  for(const publication of publications){
    publicationByMessage.set(publication.message_id,publication);
  }

  const conversation=messages.map(message=>({
    message,
    media:mediaByMessage.get(message.id)||[],
    replies:(repliesByMessage.get(message.id)||[]).map(reply=>({
      ...reply,
      media:replyMediaByReply.get(reply.id)||[]
    })),
    reviews:reviewsByMessage.get(message.id)||[],
    publication:publicationByMessage.get(message.id)||null
  }));

  return jsonSuccess({user,conversation});
});
app.get("/api/users/:id",async c=>{
  const admin=await requireAdmin(c.env.DB,c.req.raw);if(!admin)return jsonError("Unauthorized",401);
  const id=Number(c.req.param("id"));if(!Number.isInteger(id))return jsonError("Invalid ID");
  const user=await c.env.DB.prepare("SELECT u.*,COUNT(m.id) message_count FROM users u LEFT JOIN messages m ON m.user_id=u.id WHERE u.id=? GROUP BY u.id").bind(id).first<any>();
  if(!user)return jsonError("User not found",404);
  const messages=await c.env.DB.prepare("SELECT id,message_type,text_content,caption,status,created_at FROM messages WHERE user_id=? ORDER BY id DESC LIMIT 50").bind(id).all();
  return jsonSuccess({user,messages:messages.results||[]});
});

app.patch("/api/users/:id/block",async c=>{
  if(!checkOrigin(c.req.raw))return jsonError("Invalid origin",403);
  const admin=await requireAdmin(c.env.DB,c.req.raw);if(!admin)return jsonError("Unauthorized",401);
  const id=Number(c.req.param("id")),body=await c.req.json<{blocked?:boolean}>().catch(()=>({}));
  if(!Number.isInteger(id)||typeof body.blocked!=="boolean")return jsonError("Invalid request");
  const r=await c.env.DB.prepare("UPDATE users SET is_blocked=? WHERE id=?").bind(body.blocked?1:0,id).run();
  if(!r.meta.changes)return jsonError("User not found",404);
  await audit(c.env.DB,admin.telegram_id,body.blocked?"user_block":"user_unblock",`user_id=${id}`);return jsonSuccess();
});

// Owner-only admin management
app.get("/api/admins",async c=>{
  const admin=await requireAdmin(c.env.DB,c.req.raw);if(!admin)return jsonError("Unauthorized",401);if(!isOwner(admin))return jsonError("Owner only",403);
  const result=await c.env.DB.prepare("SELECT telegram_id,role,is_active,created_at FROM admins ORDER BY role,created_at").all();
  return jsonSuccess({admins:result.results||[]});
});

app.post("/api/admins",async c=>{
  if(!checkOrigin(c.req.raw))return jsonError("Invalid origin",403);
  const admin=await requireAdmin(c.env.DB,c.req.raw);if(!admin)return jsonError("Unauthorized",401);if(!isOwner(admin))return jsonError("Owner only",403);
  const body=await c.req.json<{telegram_id?:string}>().catch(()=>({})),id=normalizeDigits(String(body.telegram_id||"").trim());
  if(!/^\d{5,20}$/.test(id))return jsonError("Telegram ID نامعتبر است.");
  const exists=await c.env.DB.prepare("SELECT telegram_id FROM admins WHERE telegram_id=?").bind(id).first();if(exists)return jsonError("این مدیر قبلاً ثبت شده است.");
  await c.env.DB.prepare("INSERT INTO admins(telegram_id,role,is_active) VALUES (?,'admin',1)").bind(id).run();
  await audit(c.env.DB,admin.telegram_id,"admin_add",id);return jsonSuccess();
});

app.patch("/api/admins/:telegramId",async c=>{
  if(!checkOrigin(c.req.raw))return jsonError("Invalid origin",403);
  const admin=await requireAdmin(c.env.DB,c.req.raw);if(!admin)return jsonError("Unauthorized",401);if(!isOwner(admin))return jsonError("Owner only",403);
  const targetId=c.req.param("telegramId");if(targetId===OWNER_ID||targetId===admin.telegram_id)return jsonError("تغییر وضعیت مالک اصلی مجاز نیست.");
  const target=await c.env.DB.prepare("SELECT telegram_id,role FROM admins WHERE telegram_id=?").bind(targetId).first<any>();
  if(!target)return jsonError("Admin not found",404);if(target.role==="owner")return jsonError("تغییر مالک اصلی مجاز نیست.");
  const body=await c.req.json<{is_active?:boolean}>().catch(()=>({}));if(typeof body.is_active!=="boolean")return jsonError("Invalid request");
  await c.env.DB.prepare("UPDATE admins SET is_active=? WHERE telegram_id=? AND role='admin'").bind(body.is_active?1:0,targetId).run();
  if(!body.is_active)await c.env.DB.prepare("DELETE FROM admin_sessions WHERE telegram_id=?").bind(targetId).run();
  await audit(c.env.DB,admin.telegram_id,body.is_active?"admin_activate":"admin_deactivate",targetId);return jsonSuccess();
});

// ثبت انتشار فقط بعد از انتشار دستی؛ هیچ پیامی به کانال ارسال نمی‌شود.
app.post("/api/messages/:id/register-publication",async c=>{
  if(!checkOrigin(c.req.raw))return jsonError("Invalid origin",403);
  const admin=await requireAdmin(c.env.DB,c.req.raw);if(!admin)return jsonError("Unauthorized",401);
  const id=Number(c.req.param("id"));if(!Number.isInteger(id))return jsonError("Invalid ID");
  const message=await c.env.DB.prepare("SELECT id FROM messages WHERE id=?").bind(id).first();if(!message)return jsonError("Message not found",404);
  const existing=await c.env.DB.prepare("SELECT post_number FROM published_posts WHERE message_id=?").bind(id).first<any>();
  if(existing)return jsonSuccess({already_registered:true,post_number:existing.post_number});
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO post_counter(id,last_number) VALUES(1,0) ON CONFLICT(id) DO NOTHING"),
    c.env.DB.prepare("UPDATE post_counter SET last_number=last_number+1 WHERE id=1"),
    c.env.DB.prepare("INSERT INTO published_posts(post_number,message_id) SELECT last_number,? FROM post_counter WHERE id=1 AND NOT EXISTS(SELECT 1 FROM published_posts WHERE message_id=?)").bind(id,id),
  ]);
  const publication=await c.env.DB.prepare("SELECT post_number,published_at FROM published_posts WHERE message_id=?").bind(id).first<any>();
  if(!publication)return jsonError("ثبت انتشار انجام نشد.",500);
  await audit(c.env.DB,admin.telegram_id,"manual_publication_registered",`message=${id}, post=${publication.post_number}`);
  return jsonSuccess({manual:true,post_number:publication.post_number,published_at:publication.published_at,note:"فقط ثبت انتشار دستی؛ هیچ پیامی به کانال ارسال نمی‌شود."});
});

app.get("/api/publications",async c=>{
  const admin=await requireAdmin(c.env.DB,c.req.raw);if(!admin)return jsonError("Unauthorized",401);
  const result=await c.env.DB.prepare(`SELECT p.post_number,p.published_at,m.id message_id,m.text_content,m.caption,m.message_type,u.telegram_id,u.first_name,u.username
    FROM published_posts p JOIN messages m ON m.id=p.message_id JOIN users u ON u.id=m.user_id ORDER BY p.post_number DESC LIMIT 200`).all();
  return jsonSuccess({publications:result.results||[]});
});

app.get("/api/admin-logs",async c=>{
  const admin=await requireAdmin(c.env.DB,c.req.raw);if(!admin)return jsonError("Unauthorized",401);if(!isOwner(admin))return jsonError("Owner only",403);
  const limit=Math.min(Math.max(Number(c.req.query("limit")||100),1),200);
  const result=await c.env.DB.prepare("SELECT * FROM admin_logs ORDER BY id DESC LIMIT ?").bind(limit).all();
  return jsonSuccess({logs:result.results||[]});
});

// Reputation: one current score per message, with a permanent edit history.
app.post("/api/messages/:id/score", async c => {
  if (!checkOrigin(c.req.raw)) return jsonError("Invalid origin", 403);
  const admin = await requireAdmin(c.env.DB, c.req.raw);
  if (!admin) return jsonError("Unauthorized", 401);
  const messageId = Number(c.req.param("id"));
  const body = await c.req.json<{score?:number;decision?:string}>().catch(() => ({}));
  if (!Number.isInteger(messageId) || !Number.isInteger(body.score) || body.score! < 0 || body.score! > 10 || !["unused","published","analysis"].includes(body.decision || "")) {
    return jsonError("امتیاز باید بین ۰ تا ۱۰ و وضعیت گزارش معتبر باشد.");
  }
  const message = await getUserByMessage(c.env.DB, messageId);
  if (!message) return jsonError("Message not found", 404);
  const previous = await c.env.DB.prepare("SELECT score,decision FROM message_scores WHERE message_id=?")
    .bind(messageId).first<any>();
  const previousScore = Number(previous?.score || 0);
  const newScore = Number(body.score);
  const decision = body.decision!;
  if (previous && previousScore === newScore && previous.decision === decision) {
    const total = await c.env.DB.prepare("SELECT COALESCE(SUM(score),0) total FROM message_scores WHERE user_id=?")
      .bind(message.user_id).first<any>();
    return jsonSuccess({unchanged:true,total_score:total?.total||0});
  }
  await c.env.DB.batch([
    c.env.DB.prepare(`INSERT INTO message_scores(message_id,user_id,score,decision,admin_telegram_id)
      VALUES(?,?,?,?,?) ON CONFLICT(message_id) DO UPDATE SET score=excluded.score,decision=excluded.decision,
      admin_telegram_id=excluded.admin_telegram_id,updated_at=CURRENT_TIMESTAMP`)
      .bind(messageId,message.user_id,newScore,decision,admin.telegram_id),
    c.env.DB.prepare(`INSERT INTO score_events(message_id,user_id,admin_telegram_id,previous_score,new_score,delta,decision)
      VALUES(?,?,?,?,?,?,?)`).bind(messageId,message.user_id,admin.telegram_id,previousScore,newScore,newScore-previousScore,decision),
  ]);
  const totalRow = await c.env.DB.prepare("SELECT COALESCE(SUM(score),0) total FROM message_scores WHERE user_id=?")
    .bind(message.user_id).first<any>();
  const totalScore = Number(totalRow?.total || 0);
  const milestoneStatements = [];
  for (let milestone=100; milestone<=totalScore; milestone+=100) {
    milestoneStatements.push(c.env.DB.prepare(`INSERT INTO user_milestones(user_id,milestone,title)
      VALUES(?,?,?) ON CONFLICT(user_id,milestone) DO NOTHING`).bind(message.user_id,milestone,milestoneTitle(milestone)));
  }
  if (milestoneStatements.length) await c.env.DB.batch(milestoneStatements);
  if (decision === "analysis") {
    await c.env.DB.prepare(`INSERT INTO user_badges(user_id,badge_key,title,description,awarded_by)
      VALUES(?,?,?,?,?) ON CONFLICT(user_id,badge_key) DO NOTHING`)
      .bind(message.user_id,"analyst","تحلیلگر","گزارش ارسالی مبنای یک مطلب تحلیلی قرار گرفته است.",admin.telegram_id).run();
  }
  await audit(c.env.DB,admin.telegram_id,"message_score",`message=${messageId}, score=${newScore}, decision=${decision}, total=${totalScore}`);
  let notificationSent = false;
  try {
    const notification = await telegramApi(c.env,"sendMessage",{
      chat_id: message.telegram_id,
      text: `⭐ بابت گزارشی که فرستادی، ${newScore} امتیاز دریافت کردی.\nمجموع امتیازهای تو: ${totalScore}\n🎖 سطح فعلی: ${reputationLevel(totalScore)}`
    });
    notificationSent = !!notification.ok;
  } catch { notificationSent = false; }
  return jsonSuccess({score:newScore,decision,total_score:totalScore,level:reputationLevel(totalScore),notification_sent:notificationSent});
});

app.get("/api/users/:id/reputation", async c => {
  const admin = await requireAdmin(c.env.DB,c.req.raw);
  if (!admin) return jsonError("Unauthorized",401);
  const userId = Number(c.req.param("id"));
  if (!Number.isInteger(userId) || userId < 1) return jsonError("Invalid user ID");
  const user = await c.env.DB.prepare("SELECT id,telegram_id,first_name,last_name,username FROM users WHERE id=?")
    .bind(userId).first<any>();
  if (!user) return jsonError("User not found",404);
  const [total,scores,badges,milestones] = await Promise.all([
    c.env.DB.prepare("SELECT COALESCE(SUM(score),0) total_score,COUNT(*) scored_messages FROM message_scores WHERE user_id=?").bind(userId).first<any>(),
    c.env.DB.prepare(`SELECT s.message_id,s.score,s.decision,s.admin_telegram_id,s.created_at,s.updated_at,m.text_content,m.caption,m.created_at message_created_at
      FROM message_scores s JOIN messages m ON m.id=s.message_id WHERE s.user_id=? ORDER BY s.updated_at DESC`).bind(userId).all(),
    c.env.DB.prepare("SELECT badge_key,title,description,awarded_at FROM user_badges WHERE user_id=? ORDER BY awarded_at DESC").bind(userId).all(),
    c.env.DB.prepare("SELECT milestone,title,awarded_at FROM user_milestones WHERE user_id=? ORDER BY milestone").bind(userId).all()
  ]);
  const points = Number(total?.total_score || 0);
  return jsonSuccess({user,total_score:points,scored_messages:total?.scored_messages||0,level:reputationLevel(points),scores:scores.results||[],badges:badges.results||[],milestones:milestones.results||[]});
});

app.get("/api/reputation/leaderboard", async c => {
  const admin = await requireAdmin(c.env.DB,c.req.raw);
  if (!admin) return jsonError("Unauthorized",401);
  const limit = Math.min(Math.max(Number(c.req.query("limit")||50),1),100);
  const result = await c.env.DB.prepare(`SELECT u.id,u.telegram_id,u.first_name,u.username,COALESCE(SUM(s.score),0) total_score,COUNT(s.id) scored_messages
    FROM users u LEFT JOIN message_scores s ON s.user_id=u.id GROUP BY u.id HAVING total_score>0 ORDER BY total_score DESC,u.id ASC LIMIT ?`).bind(limit).all();
  return jsonSuccess({leaderboard:(result.results||[]).map((row:any)=>({...row,level:reputationLevel(Number(row.total_score||0))}))});
});

app.post("/api/users/:id/badges", async c => {
  if (!checkOrigin(c.req.raw)) return jsonError("Invalid origin",403);
  const admin = await requireAdmin(c.env.DB,c.req.raw);
  if (!admin) return jsonError("Unauthorized",401);
  const userId = Number(c.req.param("id"));
  const body = await c.req.json<{badge_key?:string;title?:string;description?:string}>().catch(()=>({}));
  const key = String(body.badge_key||"").trim().slice(0,60);
  const title = String(body.title||"").trim().slice(0,100);
  const description = String(body.description||"").trim().slice(0,500);
  if (!Number.isInteger(userId)||userId<1||!key||!title||!description) return jsonError("اطلاعات نشان کامل نیست.");
  const user = await c.env.DB.prepare("SELECT id FROM users WHERE id=?").bind(userId).first();
  if (!user) return jsonError("User not found",404);
  await c.env.DB.prepare(`INSERT INTO user_badges(user_id,badge_key,title,description,awarded_by)
    VALUES(?,?,?,?,?) ON CONFLICT(user_id,badge_key) DO NOTHING`).bind(userId,key,title,description,admin.telegram_id).run();
  await audit(c.env.DB,admin.telegram_id,"badge_awarded",`user=${userId}, badge=${key}`);
  return jsonSuccess();
});

// Export omits sessions and login-code hashes.
function csvEscape(value:unknown){
  let s=value===null||value===undefined?"":String(value);
  if(/^[\s]*[=+\-@]/.test(s))s="'"+s;
  return `"${s.replace(/"/g,'""')}"`;
}

app.get("/api/export",async c=>{
  const admin=await requireAdmin(c.env.DB,c.req.raw);if(!admin)return jsonError("Unauthorized",401);if(!isOwner(admin))return jsonError("Owner only",403);
  const format=c.req.query("format")||"json";
  if(!["json","csv"].includes(format))return jsonError("فرمت خروجی باید json یا csv باشد.");
  const [users,messages,media,replies,replyMedia,reviews,publications,admins,logs,updates,counter,scores,scoreEvents,badges,milestones]=await Promise.all([
    c.env.DB.prepare("SELECT * FROM users ORDER BY id").all(),
    c.env.DB.prepare("SELECT * FROM messages ORDER BY id").all(),
    c.env.DB.prepare("SELECT * FROM media ORDER BY id").all(),
    c.env.DB.prepare("SELECT * FROM message_replies ORDER BY id").all(),
    c.env.DB.prepare("SELECT * FROM reply_media ORDER BY id").all(),
    c.env.DB.prepare("SELECT * FROM message_reviews ORDER BY id").all(),
    c.env.DB.prepare("SELECT * FROM published_posts ORDER BY post_number").all(),
    c.env.DB.prepare("SELECT * FROM admins ORDER BY id").all(),
    c.env.DB.prepare("SELECT * FROM admin_logs ORDER BY id").all(),
    c.env.DB.prepare("SELECT * FROM telegram_updates ORDER BY update_id").all(),
    c.env.DB.prepare("SELECT * FROM post_counter WHERE id=1").first(),
    c.env.DB.prepare("SELECT * FROM message_scores ORDER BY message_id").all(),
    c.env.DB.prepare("SELECT * FROM score_events ORDER BY id").all(),
    c.env.DB.prepare("SELECT * FROM user_badges ORDER BY id").all(),
    c.env.DB.prepare("SELECT * FROM user_milestones ORDER BY id").all(),
  ]);
  const data={exported_at:new Date().toISOString(),users:users.results||[],messages:messages.results||[],media:media.results||[],
    replies:replies.results||[],reply_media:replyMedia.results||[],reviews:reviews.results||[],publications:publications.results||[],
    message_scores:scores.results||[],score_events:scoreEvents.results||[],user_badges:badges.results||[],user_milestones:milestones.results||[],
    admins:admins.results||[],admin_logs:logs.results||[],telegram_updates:updates.results||[],post_counter:counter||null};
  await audit(c.env.DB,admin.telegram_id,"data_export",format);
  if(format==="json")return new Response(JSON.stringify(data,null,2),{headers:{"Content-Type":"application/json; charset=utf-8","Content-Disposition":'attachment; filename="havashi-backup.json"',"Cache-Control":"no-store"}});
  const rows=data.messages as any[],columns=["id","user_id","message_type","text_content","caption","status","telegram_message_id","reply_to_post_number","created_at"];
  const csv=[columns.map(csvEscape).join(","),...rows.map(row=>columns.map(col=>csvEscape(row[col])).join(","))].join("\r\n");
  return new Response("\uFEFF"+csv,{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="havashi-messages.csv"',"Cache-Control":"no-store"}});
});

app.get("*",async c=>{
  const handler=createRequestHandler(()=>import("virtual:react-router/server-build"),import.meta.env.MODE);
  return handler(c.req.raw,{cloudflare:{env:c.env,ctx:c.executionCtx}});
});

export default app;
