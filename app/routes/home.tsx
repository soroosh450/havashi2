import type { Route } from "./+types/home";

export function meta({}: Route.MetaArgs) {
  return [
    { title: "حواشی | پنل مدیریت" },
    { name: "description", content: "پنل مدیریت رسانه حواشی" },
  ];
}

export async function loader({ context }: Route.LoaderArgs) {
  try {
    const result = await context.cloudflare.env.DB
      .prepare("SELECT 1 AS ok")
      .first<{ ok: number }>();

    return { dbConnected: result?.ok === 1 };
  } catch {
    return { dbConnected: false };
  }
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
      <h1>حواشی</h1>
      <p>پنل مدیریت رسانه دانشجویی</p>

      <section style={{
        background: "#1b2330",
        padding: "20px",
        borderRadius: "13px",
        marginTop: "25px"
      }}>
        <h2>وضعیت اتصال دیتابیس</h2>
        <strong style={{
          color: loaderData.dbConnected ? "#6ee7b7" : "#f87171"
        }}>
          {loaderData.dbConnected
            ? "متصل و فعال"
            : "اتصال برقرار نشد"}
        </strong>
      </section>
    </main>
  );
}
