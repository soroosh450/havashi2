
import { useEffect, useState } from "react";
import type { Route } from "./+types/home";

type AuthInfo = {
  authenticated: boolean;
  telegram_id?: string;
  role?: string;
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

export default function Home({ loaderData }: Route.ComponentProps) {
  const [auth, setAuth] = useState<AuthInfo | null>(null);
  const [telegramId, setTelegramId] = useState("");
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    fetch("/api/auth/me", { credentials: "same-origin" })
      .then(async (res) => {
        if (res.ok) {
          setAuth(await res.json());
        }
      })
      .catch(() => setError("ارتباط با سرور برقرار نشد."))
      .finally(() => setLoading(false));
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
    } catch {
      setError("ارتباط با سرور برقرار نشد.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLogout() {
    await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    });
    setAuth(null);
    setCode("");
    setTelegramId("");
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
      <main dir="rtl" style={{
        ...pageStyle,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}>
        <form onSubmit={handleLogin} style={{
          width: "100%",
          maxWidth: "390px",
          background: "#1b2330",
          border: "1px solid #293647",
          borderRadius: "18px",
          padding: "28px",
          boxSizing: "border-box",
        }}>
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
            placeholder="مثلاً 1172690221"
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

          <p style={{
            color: "#64748b",
            fontSize: "12px",
            marginTop: "20px",
            lineHeight: 2,
          }}>
            فقط مدیران ثبت‌شده در سامانه اجازه ورود دارند.
          </p>
        </form>
      </main>
    );
  }

  return (
    <main dir="rtl" style={pageStyle}>
      <header style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        flexWrap: "wrap",
        gap: "16px",
        borderBottom: "1px solid #293241",
        paddingBottom: "22px",
      }}>
        <div>
          <h1 style={{ margin: 0, fontSize: "27px" }}>حواشی</h1>
          <p style={{ color: "#94a3b8", marginBottom: 0 }}>
            پنل مدیریت رسانه دانشجویی
          </p>
        </div>

        <button onClick={handleLogout} style={{
          background: "#482323",
          color: "#fca5a5",
          padding: "10px 15px",
          border: 0,
          borderRadius: "9px",
          cursor: "pointer",
        }}>
          خروج از حساب
        </button>
      </header>

      <section style={{ marginTop: "24px" }}>
        <div style={{
          display: "inline-flex",
          background: "#193c32",
          color: "#6ee7b7",
          padding: "10px 14px",
          borderRadius: "9px",
          fontSize: "13px",
        }}>
          دیتابیس: {loaderData.dbConnected ? "متصل و فعال" : "اتصال برقرار نشد"}
        </div>

        <p style={{ color: "#94a3b8", fontSize: "13px" }}>
          نقش شما: {auth.role === "owner" ? "مالک اصلی" : "مدیر"}
        </p>
      </section>

      <section style={{ marginTop: "30px" }}>
        <h2 style={{ fontSize: "20px" }}>نمای کلی</h2>

        <div style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
          gap: "14px",
        }}>
          {[
            ["پیام‌های دریافتی", "۰"],
            ["در انتظار تأیید", "۰"],
            ["مطالب منتشرشده", "۰"],
            ["کاربران", "۰"],
          ].map(([label, value]) => (
            <div key={label} style={{
              background: "#1b2330",
              border: "1px solid #293647",
              borderRadius: "13px",
              padding: "20px",
            }}>
              <p style={{ color: "#94a3b8", marginTop: 0 }}>{label}</p>
              <strong style={{ fontSize: "29px" }}>{value}</strong>
            </div>
          ))}
        </div>
      </section>

      <section style={{ marginTop: "32px" }}>
        <h2 style={{ fontSize: "20px" }}>بخش‌های مدیریت</h2>

        <div style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
          gap: "14px",
        }}>
          {[
            ["📥", "صندوق پیام‌ها", "دریافت و بررسی پیام‌های دانشجویان"],
            ["📝", "انتشار مطالب", "تأیید و انتشار در کانال"],
            ["👥", "مدیریت کاربران", "مشاهده و مدیریت فرستندگان"],
            ["💬", "گفت‌وگوها", "پاسخ خصوصی به دانشجویان"],
            ["🗂️", "آرشیو", "جست‌وجو در مطالب و سوابق"],
            ["⚙️", "تنظیمات", "مدیریت دسترسی و سامانه"],
          ].map(([icon, title, description]) => (
            <div key={title} style={{
              background: "#1b2330",
              border: "1px solid #293647",
              borderRadius: "13px",
              padding: "20px",
            }}>
              <div style={{ fontSize: "25px" }}>{icon}</div>
              <h3>{title}</h3>
              <p style={{ color: "#94a3b8", fontSize: "13px" }}>
                {description}
              </p>
            </div>
          ))}
        </div>
      </section>

      <footer style={{
        marginTop: "45px",
        color: "#64748b",
        borderTop: "1px solid #293241",
        paddingTop: "18px",
        fontSize: "12px",
      }}>
        حواشی | سامانه مدیریت مستقل
      </footer>
    </main>
  );
}
