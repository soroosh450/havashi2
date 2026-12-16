
import type { Route } from "./+types/home";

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
  return (
    <main dir="rtl" style={{
      minHeight: "100vh",
      background: "#10141d",
      color: "#f1f5f9",
      fontFamily: "Tahoma, sans-serif",
      padding: "24px",
      boxSizing: "border-box"
    }}>
      <header style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        flexWrap: "wrap",
        gap: "16px",
        borderBottom: "1px solid #293241",
        paddingBottom: "22px"
      }}>
        <div>
          <h1 style={{ margin: 0, fontSize: "27px" }}>حواشی</h1>
          <p style={{ color: "#94a3b8", marginBottom: 0 }}>
            پنل مدیریت رسانه دانشجویی
          </p>
        </div>

        <span style={{
          background: "#193c32",
          color: "#6ee7b7",
          padding: "9px 15px",
          borderRadius: "9px"
        }}>
          سامانه مدیریت
        </span>
      </header>

      <section style={{ marginTop: "24px" }}>
        <div style={{
          display: "inline-flex",
          alignItems: "center",
          gap: "8px",
          background: loaderData.dbConnected ? "#193c32" : "#482323",
          color: loaderData.dbConnected ? "#6ee7b7" : "#fca5a5",
          padding: "10px 14px",
          borderRadius: "9px",
          fontSize: "13px"
        }}>
          <span>{loaderData.dbConnected ? "●" : "●"}</span>
          دیتابیس: {loaderData.dbConnected ? "متصل و فعال" : "اتصال برقرار نشد"}
        </div>
      </section>

      <section style={{ marginTop: "30px" }}>
        <h2 style={{ fontSize: "20px" }}>نمای کلی</h2>

        <div style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
          gap: "14px"
        }}>
          {[
            ["پیام‌های دریافتی", "۰"],
            ["در انتظار تأیید", "۰"],
            ["مطالب منتشرشده", "۰"],
            ["کاربران", "۰"]
          ].map(([label, value]) => (
            <div key={label} style={{
              background: "#1b2330",
              border: "1px solid #293647",
              borderRadius: "13px",
              padding: "20px"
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
          gap: "14px"
        }}>
          {[
            ["📥", "صندوق پیام‌ها", "دریافت و بررسی پیام‌های دانشجویان"],
            ["📝", "انتشار مطالب", "تأیید و انتشار در کانال"],
            ["👥", "مدیریت کاربران", "مشاهده و مدیریت فرستندگان"],
            ["💬", "گفت‌وگوها", "پاسخ خصوصی به دانشجویان"],
            ["🗂️", "آرشیو", "جست‌وجو در مطالب و سوابق"],
            ["⚙️", "تنظیمات", "مدیریت دسترسی و سامانه"]
          ].map(([icon, title, description]) => (
            <div key={title} style={{
              background: "#1b2330",
              border: "1px solid #293647",
              borderRadius: "13px",
              padding: "20px"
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
        fontSize: "12px"
      }}>
        حواشی | سامانه مدیریت مستقل
      </footer>
    </main>
  );
}
