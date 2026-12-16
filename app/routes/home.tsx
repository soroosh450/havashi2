
import { useEffect, useState } from "react";
import type { Route } from "./+types/home";

type AuthInfo = {
  authenticated: boolean;
  telegram_id?: string;
  role?: string;
};

type MediaItem = {
  file_id: string;
  media_type: string;
  file_name?: string | null;
  mime_type?: string | null;
  file_size?: number | null;
};

type InboxMessage = {
  id: number;
  message_type: string;
  text_content: string | null;
  caption: string | null;
  status: string;
  created_at: string;
  reply_to_post_number: number | null;
  telegram_id: string;
  first_name: string | null;
  last_name: string | null;
  username: string | null;
  media: string | MediaItem[] | null;
};

export function meta({}: Route.MetaArgs) {
  return [
    { title: "حواشی | پنل مدیریت" },
    { name: "description", content: "پنل مدیریت رسانه حواشی" },
  ];
}

export async function loader({ context }: Route.LoaderArgs) {
  let dbConnected = false;

  try {
    const result = await context.cloudflare.env.DB
      .prepare("SELECT 1 AS ok")
      .first<{ ok: number }>();

    dbConnected = result?.ok === 1;
  } catch {
    dbConnected = false;
  }

  return { dbConnected };
}

function getMediaItems(media: InboxMessage["media"]): MediaItem[] {
  if (!media) return [];

  if (Array.isArray(media)) return media;

  try {
    const parsed = JSON.parse(media);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function formatDate(value: string): string {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return value;

  return date.toLocaleString("fa-IR", {
    dateStyle: "short",
    timeStyle: "short",
  });
}

function messageTypeLabel(type: string): string {
  const labels: Record<string, string> = {
    text: "متن",
    photo: "عکس",
    video: "ویدیو",
    voice: "پیام صوتی",
    audio: "فایل صوتی",
    document: "سند",
    animation: "گیف",
    video_note: "ویدیوی گرد",
    sticker: "استیکر",
    other: "سایر",
  };

  return labels[type] || type;
}

export default function Home({ loaderData }: Route.ComponentProps) {
  const [auth, setAuth] = useState<AuthInfo | null>(null);
  const [telegramId, setTelegramId] = useState("");
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const [messages, setMessages] = useState<InboxMessage[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [messagesError, setMessagesError] = useState("");

  async function loadMessages() {
    setMessagesLoading(true);
    setMessagesError("");

    try {
      const res = await fetch("/api/messages", {
        credentials: "same-origin",
      });

      if (res.status === 401) {
        setAuth(null);
        setMessages([]);
        setMessagesError("نشست ورود منقضی شده است. دوباره وارد شوید.");
        return;
      }

      if (!res.ok) {
        throw new Error("دریافت پیام‌ها ناموفق بود.");
      }

      const data = await res.json();

      if (!data.ok || !Array.isArray(data.messages)) {
        throw new Error("پاسخ سرور معتبر نیست.");
      }

      setMessages(data.messages);
    } catch {
      setMessagesError("دریافت پیام‌ها با خطا مواجه شد.");
    } finally {
      setMessagesLoading(false);
    }
  }

  useEffect(() => {
    let active = true;

    async function checkAuth() {
      try {
        const res = await fetch("/api/auth/me", {
          credentials: "same-origin",
        });

        if (!active) return;

        if (res.ok) {
          const data: AuthInfo = await res.json();
          setAuth(data);

          if (data.authenticated) {
            await loadMessages();
          }
        }
      } catch {
        if (active) setError("ارتباط با سرور برقرار نشد.");
      } finally {
        if (active) setLoading(false);
      }
    }

    checkAuth();

    return () => {
      active = false;
    };
  }, []);

  async function handleLogin(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    setSubmitting(true);

    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          telegram_id: telegramId.trim(),
          code: code.trim(),
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        setError("کد ورود اشتباه است یا اعتبار آن تمام شده.");
        return;
      }

      setAuth({
        authenticated: true,
        telegram_id: telegramId.trim(),
        role: data.role,
      });

      await loadMessages();
    } catch {
      setError("ارتباط با سرور برقرار نشد.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLogout() {
    try {
      await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
      });
    } finally {
      setAuth(null);
      setMessages([]);
      setCode("");
      setTelegramId("");
      setMessagesError("");
    }
  }

  const pageStyle: React.CSSProperties = {
    minHeight: "100vh",
    background: "#10141d",
    color: "#f1f5f9",
    fontFamily: "Tahoma, sans-serif",
    padding: "24px",
    boxSizing: "border-box",
  };

  if (loading) {
    return (
      <main dir="rtl" style={pageStyle}>
        <p>در حال بررسی وضعیت ورود...</p>
      </main>
    );
  }

  if (!auth?.authenticated) {
    return (
      <main
        dir="rtl"
        style={{
          ...pageStyle,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <form
          onSubmit={handleLogin}
          style={{
            width: "100%",
            maxWidth: "390px",
            background: "#1b2330",
            border: "1px solid #293647",
            borderRadius: "18px",
            padding: "28px",
            boxSizing: "border-box",
          }}
        >
          <h1 style={{ fontSize: "28px", marginTop: 0 }}>حواشی</h1>

          <p style={{ color: "#94a3b8", marginBottom: "28px" }}>
            ورود امن مدیران پنل
          </p>

          <label style={{ display: "block", marginBottom: "9px" }}>
            شناسه تلگرام
          </label>

          <input
            value={telegramId}
            onChange={(e) => setTelegramId(e.target.value)}
            inputMode="numeric"
            required
            placeholder="شناسه تلگرام"
            style={{
              width: "100%",
              padding: "14px",
              boxSizing: "border-box",
              background: "#10141d",
              color: "white",
              border: "1px solid #39475a",
              borderRadius: "9px",
              marginBottom: "20px",
              fontSize: "16px",
            }}
          />

          <label style={{ display: "block", marginBottom: "9px" }}>
            کد شش‌رقمی تلگرام
          </label>

          <input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            inputMode="numeric"
            maxLength={6}
            required
            placeholder="کد ارسال‌شده توسط ربات"
            style={{
              width: "100%",
              padding: "14px",
              boxSizing: "border-box",
              background: "#10141d",
              color: "white",
              border: "1px solid #39475a",
              borderRadius: "9px",
              marginBottom: "20px",
              fontSize: "18px",
              letterSpacing: "5px",
              textAlign: "center",
            }}
          />

          {error && (
            <p style={{ color: "#fca5a5", fontSize: "13px" }}>
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            style={{
              width: "100%",
              padding: "14px",
              background: "#2563eb",
              color: "white",
              border: 0,
              borderRadius: "9px",
              fontSize: "16px",
              cursor: "pointer",
            }}
          >
            {submitting ? "در حال بررسی..." : "ورود به پنل"}
          </button>

          <p
            style={{
              color: "#64748b",
              fontSize: "12px",
              marginTop: "20px",
              lineHeight: 2,
            }}
          >
            فقط مدیران ثبت‌شده در سامانه اجازه ورود دارند.
          </p>
        </form>
      </main>
    );
  }

  return (
    <main dir="rtl" style={pageStyle}>
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "16px",
          borderBottom: "1px solid #293241",
          paddingBottom: "22px",
        }}
      >
        <div>
          <h1 style={{ margin: 0, fontSize: "27px" }}>حواشی</h1>
          <p style={{ color: "#94a3b8", marginBottom: 0 }}>
            پنل مدیریت رسانه دانشجویی
          </p>
        </div>

        <button
          onClick={handleLogout}
          style={{
            background: "#482323",
            color: "#fca5a5",
            padding: "10px 15px",
            border: 0,
            borderRadius: "9px",
            cursor: "pointer",
          }}
        >
          خروج از حساب
        </button>
      </header>

      <section style={{ marginTop: "24px" }}>
        <div
          style={{
            display: "inline-flex",
            background: loaderData.dbConnected ? "#193c32" : "#482323",
            color: loaderData.dbConnected ? "#6ee7b7" : "#fca5a5",
            padding: "10px 14px",
            borderRadius: "9px",
            fontSize: "13px",
          }}
        >
          دیتابیس: {loaderData.dbConnected ? "متصل و فعال" : "اتصال برقرار نشد"}
        </div>

        <p style={{ color: "#94a3b8", fontSize: "13px" }}>
          نقش شما: {auth.role === "owner" ? "مالک اصلی" : "مدیر"}
        </p>
      </section>

      <section style={{ marginTop: "30px" }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "12px",
          }}
        >
          <h2 style={{ fontSize: "20px" }}>صندوق پیام‌ها</h2>

          <button
            onClick={loadMessages}
            disabled={messagesLoading}
            style={{
              background: "#263b59",
              color: "#bfdbfe",
              border: "1px solid #385477",
              borderRadius: "9px",
              padding: "10px 15px",
              cursor: "pointer",
            }}
          >
            {messagesLoading ? "در حال دریافت..." : "تازه‌سازی پیام‌ها"}
          </button>
        </div>

        <div
          style={{
            background: "#1b2330",
            border: "1px solid #293647",
            borderRadius: "13px",
            padding: "18px",
            marginTop: "12px",
          }}
        >
          <p style={{ color: "#94a3b8", margin: 0 }}>
            تعداد پیام‌های دریافت‌شده در این فهرست
          </p>

          <strong style={{ fontSize: "30px" }}>
            {messages.length.toLocaleString("fa-IR")}
          </strong>
          <span style={{ color: "#64748b", fontSize: "12px" }}>
            {" "}از حداکثر ۱۰۰ پیام آخر
          </span>
        </div>

        {messagesError && (
          <p style={{ color: "#fca5a5", marginTop: "18px" }}>
            {messagesError}
          </p>
        )}

        {messagesLoading && messages.length === 0 && (
          <p style={{ color: "#94a3b8", marginTop: "20px" }}>
            در حال دریافت پیام‌ها...
          </p>
        )}

        {!messagesLoading && !messagesError && messages.length === 0 && (
          <div
            style={{
              background: "#1b2330",
              border: "1px solid #293647",
              borderRadius: "13px",
              padding: "25px",
              marginTop: "15px",
              textAlign: "center",
              color: "#94a3b8",
            }}
          >
            هنوز پیامی در صندوق ثبت نشده است.
          </div>
        )}

        <div
          style={{
            display: "grid",
            gap: "14px",
            marginTop: "16px",
          }}
        >
          {messages.map((message) => {
            const mediaItems = getMediaItems(message.media);

            const senderName = [
              message.first_name,
              message.last_name,
            ].filter(Boolean).join(" ") || "کاربر بدون نام";

            return (
              <article
                key={message.id}
                style={{
                  background: "#1b2330",
                  border: "1px solid #293647",
                  borderRadius: "13px",
                  padding: "18px",
                  overflowWrap: "anywhere",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "10px",
                  }}
                >
                  <strong style={{ fontSize: "16px" }}>
                    {senderName}
                  </strong>

                  <span
                    style={{
                      background: "#263b59",
                      color: "#bfdbfe",
                      padding: "6px 10px",
                      borderRadius: "7px",
                      fontSize: "12px",
                    }}
                  >
                    {messageTypeLabel(message.message_type)}
                  </span>
                </div>

                <p
                  style={{
                    color: "#94a3b8",
                    fontSize: "12px",
                    lineHeight: 2,
                    marginBottom: "8px",
                  }}
                >
                  شناسه: {message.telegram_id}
                  {message.username ? ` | @${message.username}` : ""}
                </p>

                <p
                  style={{
                    color: "#64748b",
                    fontSize: "12px",
                    marginTop: 0,
                  }}
                >
                  زمان دریافت: {formatDate(message.created_at)}
                </p>

                {message.text_content && (
                  <div
                    style={{
                      background: "#101923",
                      borderRadius: "9px",
                      padding: "13px",
                      marginTop: "12px",
                      whiteSpace: "pre-wrap",
                      lineHeight: 2,
                      fontSize: "14px",
                    }}
                  >
                    {message.text_content}
                  </div>
                )}

                {message.caption && (
                  <div
                    style={{
                      background: "#101923",
                      borderRadius: "9px",
                      padding: "13px",
                      marginTop: "12px",
                      whiteSpace: "pre-wrap",
                      lineHeight: 2,
                      fontSize: "14px",
                    }}
                  >
                    {message.caption}
                  </div>
                )}

                {mediaItems.length > 0 && (
                  <div style={{ marginTop: "14px" }}>
                    <p style={{ color: "#94a3b8", fontSize: "13px" }}>
                      فایل‌های پیوست:
                    </p>

                    {mediaItems.map((item, index) => (
                      <div
                        key={`${item.file_id}-${index}`}
                        style={{
                          background: "#101923",
                          borderRadius: "8px",
                          padding: "10px",
                          marginTop: "7px",
                          fontSize: "12px",
                          color: "#cbd5e1",
                          lineHeight: 2,
                        }}
                      >
                        نوع: {messageTypeLabel(item.media_type)}
                        {item.file_name && (
                          <div>نام فایل: {item.file_name}</div>
                        )}
                        {item.mime_type && (
                          <div>فرمت: {item.mime_type}</div>
                        )}
                        {item.file_size && (
                          <div>
                            حجم: {(
                              item.file_size / 1024
                            ).toFixed(1)} کیلوبایت
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                <div
                  style={{
                    marginTop: "14px",
                    color: "#94a3b8",
                    fontSize: "12px",
                  }}
                >
                  وضعیت پیام: {message.status}
                  {message.reply_to_post_number
                    ? ` | پاسخ به حواشی ${message.reply_to_post_number}`
                    : ""}
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <footer
        style={{
          marginTop: "45px",
          color: "#64748b",
          borderTop: "1px solid #293241",
          paddingTop: "18px",
          fontSize: "12px",
        }}
      >
        حواشی | سامانه مدیریت مستقل
      </footer>
    </main>
  );
}
