
import { useCallback, useEffect, useRef, useState } from "react";
import type { Route } from "./+types/home";

type Admin = { telegram_id: string; role: "owner" | "admin" };
type MediaItem = {
  id: number;
  media_type: string;
  file_name?: string | null;
  mime_type?: string | null;
  file_size?: number | null;
};
type Message = {
  id: number;
  user_id: number;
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
  is_blocked?: number;
  reputation_score?: number | null;
  reputation_decision?: string | null;
  media?: MediaItem[];
  reply_count?: number;
  media_count?: number;
};
type Reply = {
  id: number;
  reply_text: string | null;
  admin_telegram_id: string;
  created_at: string;
  media: MediaItem[];
};
type Detail = {
  message: Message;
  media: MediaItem[];
  replies: Reply[];
  reviews: any[];
  publication: any | null;
};

export function meta({}: Route.MetaArgs) {
  return [
    { title: "حواشی | پنل مدیریت" },
    { name: "description", content: "پنل مدیریت رسانه حواشی" }
  ];
}

export async function loader({ context }: Route.LoaderArgs) {
  let dbConnected = false;
  try {
    const r = await context.cloudflare.env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
    dbConnected = r?.ok === 1;
  } catch {}
  return { dbConnected };
}

function date(v: string) {
  const d = new Date(v.replace(" ", "T") + (v.includes("Z") ? "" : "Z"));
  return isNaN(d.getTime())
    ? v
    : d.toLocaleString("fa-IR", { dateStyle: "short", timeStyle: "short" });
}

function size(v?: number | null) {
  if (!v) return "";
  return v < 1024
    ? `${v} بایت`
    : v < 1048576
      ? `${(v / 1024).toFixed(1)} کیلوبایت`
      : `${(v / 1048576).toFixed(2)} مگابایت`;
}

function label(v: string) {
  return ({
    new: "جدید",
    read: "خوانده‌شده",
    archived: "بایگانی",
    needs_review: "نیازمند بررسی",
    approved: "تأییدشده",
    rejected: "ردشده"
  } as Record<string, string>)[v] || v;
}

function Media({ item, reply = false }: { item: MediaItem; reply?: boolean }) {
  const url = `/api/${reply ? "reply-media" : "media"}/${item.id}`;
  const mime = item.mime_type || "";
  const type = item.media_type;

  const image =
    type === "photo" ||
    (type === "sticker" && mime.startsWith("image/")) ||
    (type === "document" && mime.startsWith("image/"));

  const video =
    ["video", "video_note", "animation"].includes(type) ||
    (type === "document" && mime.startsWith("video/"));

  const audio =
    ["voice", "audio"].includes(type) ||
    (type === "document" && mime.startsWith("audio/"));

  return (
    <div style={{ background: "#101923", padding: 10, borderRadius: 9, marginTop: 9 }}>
      <div style={{ fontSize: 12, color: "#94a3b8", marginBottom: 7 }}>
        {type} · {size(item.file_size)} · {item.file_name || ""}
      </div>

      {image ? (
        <a href={url} target="_blank" rel="noreferrer">
          <img
            src={url}
            loading="lazy"
            alt=""
            style={{
              maxWidth: "100%",
              maxHeight: 360,
              display: "block",
              margin: "auto",
              objectFit: "contain"
            }}
          />
        </a>
      ) : video ? (
        <video
          src={url}
          controls
          playsInline
          preload="metadata"
          style={{ width: "100%", maxHeight: 360 }}
        />
      ) : audio ? (
        <audio src={url} controls style={{ width: "100%" }} />
      ) : (
        <a href={url} style={{ color: "#93c5fd" }}>
          دریافت فایل
        </a>
      )}
    </div>
  );
}

async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options
  });

  const type = response.headers.get("content-type") || "";

  if (!type.includes("application/json")) {
    if (!response.ok) throw new Error(`خطای سرور (${response.status})`);
    return response;
  }

  const data = await response.json();

  if (!response.ok || data.success !== true) {
    throw new Error(data.error || "درخواست ناموفق بود.");
  }

  return data;
}

export default function Home({ loaderData }: Route.ComponentProps) {
  const [admin, setAdmin] = useState<Admin | null>(null);
  const [loading, setLoading] = useState(true);

  const [telegramId, setTelegramId] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const [tab, setTab] = useState("messages");
  const [messages, setMessages] = useState<Message[]>([]);
  const [total, setTotal] = useState(0);
  const [statusCounts, setStatusCounts] = useState({ new: 0, read: 0, needs_review: 0, archived: 0 });
  const [notificationText, setNotificationText] = useState("");
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const pollingRef = useRef(false);
  const latestSeenRef = useRef(0);
  const activeUserRef = useRef<number | null>(null);
  const chatBodyRef = useRef<HTMLDivElement | null>(null);
  const scrollToLatestOnNextThreadRef = useRef(false);
  const unreadBoundaryRef = useRef<number | null>(null);
  const [unreadBoundaryId, setUnreadBoundaryId] = useState<number | null>(null);

  const [offset, setOffset] = useState(0);
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const [detail, setDetail] = useState<Detail | null>(null);
  const [thread, setThread] = useState<Detail[]>([]);
  const [detailId, setDetailId] = useState<number | null>(null);

  useEffect(() => {
    if (!scrollToLatestOnNextThreadRef.current) return;
    scrollToLatestOnNextThreadRef.current = false;
    const element = chatBodyRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [thread]);

  const [replyText, setReplyText] = useState("");
  const [replyFile, setReplyFile] = useState<File | null>(null);
  const [replyCaption, setReplyCaption] = useState("");
  const [replyType, setReplyType] = useState("document");

  const [note, setNote] = useState("");
  const [notice, setNotice] = useState("");

  const [users, setUsers] = useState<any[]>([]);
  const [userQuery, setUserQuery] = useState("");
  const [selectedUser, setSelectedUser] = useState<any | null>(null);

  const [admins, setAdmins] = useState<any[]>([]);
  const [newAdmin, setNewAdmin] = useState("");

  const [publications, setPublications] = useState<any[]>([]);
  const [logs, setLogs] = useState<any[]>([]);
  const [reputation, setReputation] = useState<any | null>(null);
  const [leaderboard, setLeaderboard] = useState<any[]>([]);
  const [leaderboardProfile, setLeaderboardProfile] = useState<any | null>(null);
  const [scoreDrafts, setScoreDrafts] = useState<Record<number, { score: string; decision: string }>>({});
  const [badgeKey, setBadgeKey] = useState("exclusive_report");
  const [badgeTitle, setBadgeTitle] = useState("خبرنگار اختصاصی");
  const [badgeDescription, setBadgeDescription] = useState("گزارش اختصاصی معتبر ارسال کرده است.");

  const owner = admin?.role === "owner";

  const loadMessages = useCallback(async () => {
    const p = new URLSearchParams({
      limit: "100",
      offset: String(offset)
    });

    if (status) p.set("status", status);
    if (query) p.set("q", query);
    if (from) p.set("from", from);
    if (to) p.set("to", to);

    const d: any = await api(`/api/messages?${p}`);
    setMessages(d.messages || []);
    setTotal(d.total || 0);
    setStatusCounts(d.status_counts || { new: 0, read: 0, needs_review: 0, archived: 0 });
    const newest = Number(d.latest_message_id || 0);
    if (latestSeenRef.current === 0) latestSeenRef.current = newest;
  }, [offset, status, query, from, to]);

  // دریافت تاریخچه، ثبت خوانده‌شدن پیام‌های جدید و نگه‌داشتن جداکننده در همین نشست گفتگو
  const loadConversation = useCallback(async (userId: number, preferredId?: number) => {
    if (activeUserRef.current !== userId) {
      unreadBoundaryRef.current = null;
      setUnreadBoundaryId(null);
    }

    const result: any = await api(`/api/users/${userId}/conversation`);
    let details: Detail[] = (result.conversation || []).map((item: any) => ({
      message: item.message,
      media: item.media || [],
      replies: item.replies || [],
      reviews: item.reviews || [],
      publication: item.publication || null
    }));

    const firstUnread = details.find(x => x.message.status === "new")?.message.id ?? null;
    if (firstUnread !== null && unreadBoundaryRef.current === null) {
      unreadBoundaryRef.current = firstUnread;
      setUnreadBoundaryId(firstUnread);
    }

    if (firstUnread !== null) {
      await api(`/api/users/${userId}/mark-read`, { method: "POST" });
      details = details.map(item => item.message.status === "new"
        ? { ...item, message: { ...item.message, status: "read" } }
        : item
      );
      await loadMessages().catch(() => {});
    }

    scrollToLatestOnNextThreadRef.current = true;
    setThread(details);
    activeUserRef.current = userId;

    const selected =
      details.find(x => x.message.id === preferredId) ||
      details[details.length - 1] ||
      null;

    setDetail(selected);
    setDetailId(selected?.message.id ?? null);
    if (selected) {
      const profile: any = await api(`/api/users/${userId}/reputation`);
      setReputation(profile);
    } else {
      setReputation(null);
    }
  }, [loadMessages]);

  const loadDetail = useCallback(async (id: number) => {
    const d: any = await api(`/api/messages/${id}`);
    await loadConversation(d.message.user_id, id);
  }, [loadConversation]);

  const loadUsers = useCallback(async () => {
    const d: any = await api(
      `/api/users?limit=100&q=${encodeURIComponent(userQuery)}`
    );
    setUsers(d.users || []);
  }, [userQuery]);

  const loadOwnerData = useCallback(async () => {
    if (!owner) return;

    const [a, p, l]: any[] = await Promise.all([
      api("/api/admins"),
      api("/api/publications"),
      api("/api/admin-logs")
    ]);

    setAdmins(a.admins || []);
    setPublications(p.publications || []);
    setLogs(l.logs || []);
  }, [owner]);

  useEffect(() => {
    (async () => {
      try {
        const d: any = await api("/api/auth/me");
        setAdmin(d.admin);
      } catch {
        setAdmin(null);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  useEffect(() => {
    if (admin && tab === "messages") {
      loadMessages().catch(e => setError(e.message));
    }
  }, [admin, tab, loadMessages]);

  useEffect(() => {
    if (admin && tab === "reputation") loadLeaderboard().catch(e => setError(e.message));
  }, [admin, tab]);

  // Automatic inbox refresh and new-message detection while the panel is open.
  useEffect(() => {
    if (!admin || tab !== "messages") return;

    let cancelled = false;
    const poll = async () => {
      if (pollingRef.current || cancelled) return;
      pollingRef.current = true;
      try {
        const p = new URLSearchParams({ limit: "100", offset: String(offset) });
        if (status) p.set("status", status);
        if (query) p.set("q", query);
        if (from) p.set("from", from);
        if (to) p.set("to", to);
        const d: any = await api(`/api/messages?${p}`);
        if (cancelled) return;
        setMessages(d.messages || []);
        setTotal(d.total || 0);
        setStatusCounts(d.status_counts || { new: 0, read: 0, needs_review: 0, archived: 0 });
        const newest = Number(d.latest_message_id || 0);
    
        if (latestSeenRef.current && newest > latestSeenRef.current) {
          const message = "پیام جدید دریافت شد.";
          setNotificationText(message);
          setNotice(message);
          if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
            new Notification("حواشی · پیام جدید", { body: message });
          }
          window.setTimeout(() => setNotificationText(""), 6500);
        }
        latestSeenRef.current = Math.max(latestSeenRef.current, newest);

        const activeUser = activeUserRef.current;
        if (activeUser !== null) {
          const conversation: any = await api(`/api/users/${activeUser}/conversation`);
          if (!cancelled) {
            let details: Detail[] = (conversation.conversation || []).map((item: any) => ({
              message: item.message,
              media: item.media || [],
              replies: item.replies || [],
              reviews: item.reviews || [],
              publication: item.publication || null
            }));
            const firstUnread = details.find(x => x.message.status === "new")?.message.id ?? null;
            if (firstUnread !== null) {
              if (unreadBoundaryRef.current === null) {
                unreadBoundaryRef.current = firstUnread;
                setUnreadBoundaryId(firstUnread);
              }
              await api(`/api/users/${activeUser}/mark-read`, { method: "POST" });
              details = details.map(item => item.message.status === "new"
                ? { ...item, message: { ...item.message, status: "read" } }
                : item
              );
              await loadMessages().catch(() => {});
            }
            setThread(details);
            setDetail(current =>
              details.find(x => x.message.id === current?.message.id) || details[details.length - 1] || null
            );
            setDetailId(current =>
              details.some(x => x.message.id === current)
                ? current
                : (details[details.length - 1]?.message.id ?? null)
            );
          }
        }
      } catch (e: any) {
        if (!cancelled && e.message !== "Unauthorized") setError(e.message || "خطا در تازه‌سازی خودکار");
      } finally {
        pollingRef.current = false;
      }
    };

    const timer = window.setInterval(poll, 7000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [admin, tab, offset, status, query, from, to, loadMessages]);

  useEffect(() => {
    if (admin && tab === "users") {
      loadUsers().catch(e => setError(e.message));
    }
  }, [admin, tab, loadUsers]);

  useEffect(() => {
    if (admin && ["admins", "publications", "logs"].includes(tab)) {
      loadOwnerData().catch(e => setError(e.message));
    }
  }, [admin, tab, loadOwnerData]);

  async function enableNotifications() {
    if (!("Notification" in window)) {
      setError("این مرورگر اعلان دسکتاپ را پشتیبانی نمی‌کند.");
      return;
    }
    const permission = await Notification.requestPermission();
    setNotificationsEnabled(permission === "granted");
    setNotice(permission === "granted" ? "اعلان‌های مرورگر فعال شد." : "اجازه اعلان داده نشد؛ اعلان داخل پنل همچنان فعال است.");
  }

  async function login(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");

    try {
      const d: any = await api("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          telegram_id: telegramId.trim(),
          code: code.trim()
        })
      });

      setAdmin(d.admin);
      setCode("");
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    try {
      await api("/api/auth/logout", { method: "POST" });
    } finally {
      setAdmin(null);
      setMessages([]);
      setThread([]);
      setDetail(null);
      activeUserRef.current = null;
      unreadBoundaryRef.current = null;
      setUnreadBoundaryId(null);
      latestSeenRef.current = 0;
    }
  }

  async function action(fn: () => Promise<any>) {
    setBusy(true);
    setError("");
    setNotice("");

    try {
      await fn();
    } catch (e: any) {
      setError(e.message || "خطا");
    } finally {
      setBusy(false);
    }
  }

  async function changeStatus(id: number, value: string) {
    await action(async () => {
      await api(`/api/messages/${id}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: value })
      });

      await loadMessages();

      const current = thread.find(x => x.message.id === id);
      if (current) await loadConversation(current.message.user_id, id);

      setNotice("وضعیت پیام تغییر کرد.");
    });
  }

  async function review(id: number, decision: string) {
    await action(async () => {
      await api(`/api/messages/${id}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision, note })
      });

      setNote("");
      await loadMessages();

      const current = thread.find(x => x.message.id === id);
      if (current) await loadConversation(current.message.user_id, id);

      setNotice("نتیجه بررسی ثبت شد.");
    });
  }

  async function sendText(id: number) {
    if (!replyText.trim()) return;

    await action(async () => {
      await api(`/api/messages/${id}/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: replyText })
      });

      setReplyText("");
      const current = thread.find(x => x.message.id === id);
      if (current) await loadConversation(current.message.user_id);
      setNotice("پاسخ خصوصی ارسال شد.");
    });
  }

  async function sendFile(id: number) {
    if (!replyFile) return;

    await action(async () => {
      const f = new FormData();
      f.set("file", replyFile);
      f.set("caption", replyCaption);
      f.set("media_type", replyType);

      await api(`/api/messages/${id}/reply-media`, {
        method: "POST",
        body: f
      });

      setReplyFile(null);
      setReplyCaption("");

      const current = thread.find(x => x.message.id === id);
      if (current) await loadConversation(current.message.user_id);

      setNotice("رسانه ارسال و در تاریخچه ثبت شد.");
    });
  }

  async function register(id: number) {
    await action(async () => {
      const d: any = await api(`/api/messages/${id}/register-publication`, {
        method: "POST"
      });

      const current = thread.find(x => x.message.id === id);
      if (current) await loadConversation(current.message.user_id, id);

      await loadMessages();

      setNotice(
        d.already_registered
          ? `قبلاً با شماره ${d.post_number} ثبت شده.`
          : `انتشار دستی با شماره ${d.post_number} ثبت شد. هیچ پیامی به کانال ارسال نشد.`
      );
    });
  }

  async function blockUser(id: number, blocked: boolean) {
    await action(async () => {
      await api(`/api/users/${id}/block`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ blocked })
      });

      await loadUsers();

      if (detail?.message.user_id === id) {
        setDetail({
          ...detail,
          message: { ...detail.message, is_blocked: blocked ? 1 : 0 }
        });
      }

      setThread(prev => prev.map(x =>
        x.message.user_id === id
          ? { ...x, message: { ...x.message, is_blocked: blocked ? 1 : 0 } }
          : x
      ));
    });
  }

  async function loadLeaderboard() {
    const d: any = await api("/api/reputation/leaderboard?limit=100");
    setLeaderboard(d.leaderboard || []);
  }

  async function openLeaderboardProfile(userId: number) {
    await action(async () => {
      const profile: any = await api(`/api/users/${userId}/reputation`);
      setLeaderboardProfile(profile);
    });
  }

  async function openLeaderboardConversation(userId: number) {
    setTab("messages");
    await loadConversation(userId);
  }

  async function saveScore(messageId: number) {
    const draft = scoreDrafts[messageId];
    if (!draft) return;
    await action(async () => {
      const d: any = await api(`/api/messages/${messageId}/score`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ score: Number(draft.score), decision: draft.decision })
      });
      const current = thread.find(x => x.message.id === messageId);
      if (current) {
        setThread(prev => prev.map(x => x.message.id === messageId
          ? { ...x, message: { ...x.message, reputation_score: Number(draft.score), reputation_decision: draft.decision } }
          : x));
        if (detail?.message.id === messageId) {
          setDetail({ ...detail, message: { ...detail.message, reputation_score: Number(draft.score), reputation_decision: draft.decision } });
        }
        const profile: any = await api(`/api/users/${current.message.user_id}/reputation`);
        setReputation(profile);
      }
      setNotice(`امتیاز ثبت شد. مجموع امتیاز خبرنگار: ${Number(d.total_score || 0).toLocaleString("fa-IR")}${d.notification_sent ? " · اعلان تلگرام ارسال شد" : " · اعلان تلگرام ارسال نشد"}`);
      loadLeaderboard().catch(() => {});
    });
  }

  async function awardBadge() {
    if (!activeMessage) return;
    await action(async () => {
      await api(`/api/users/${activeMessage.user_id}/badges`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ badge_key: badgeKey, title: badgeTitle, description: badgeDescription })
      });
      const profile: any = await api(`/api/users/${activeMessage.user_id}/reputation`);
      setReputation(profile);
      setNotice("نشان برای خبرنگار ثبت شد.");
    });
  }

  async function addAdmin() {
    await action(async () => {
      await api("/api/admins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ telegram_id: newAdmin })
      });

      setNewAdmin("");
      await loadOwnerData();
    });
  }

  async function toggleAdmin(id: string, active: boolean) {
    await action(async () => {
      await api(`/api/admins/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_active: active })
      });

      await loadOwnerData();
    });
  }

  // فهرست گفتگوها: آخرین پیام هر کاربر، بدون حذف تاریخچه او
  const conversations = messages.filter(
    (m, i) => messages.findIndex(x => x.user_id === m.user_id) === i
  );

  const activeMessage = detail?.message || null;

  const selectedName = activeMessage
    ? ([activeMessage.first_name, activeMessage.last_name].filter(Boolean).join(" ") || "کاربر بدون نام")
    : "گفتگو را انتخاب کنید";

  const nav = [
    ["messages", "گفتگوها", "messages"],
    ["users", "کاربران", "users"],
    ["reputation", "باشگاه خبرنگاران", "award"],
    ...(owner
      ? [
          ["admins", "مدیران", "admins"],
          ["publications", "آرشیو انتشار", "archive"],
          ["logs", "گزارش فعالیت", "activity"],
          ["export", "پشتیبان", "download"]
        ]
      : [])
  ];

  const page: any = {
    minHeight: "100vh",
    background: "#0e1621",
    color: "#e8edf3",
    fontFamily: "Tahoma,Arial,sans-serif",
    boxSizing: "border-box"
  };

  const card: any = {
    background: "#17212b",
    border: "1px solid #263442",
    borderRadius: 12
  };

  const field: any = {
    width: "100%",
    boxSizing: "border-box",
    padding: "11px 13px",
    borderRadius: 10,
    border: "1px solid #344454",
    background: "#101a24",
    color: "#e8edf3",
    fontSize: 14,
    outline: "none"
  };

  const actionBtn: any = {
    border: 0,
    borderRadius: 9,
    padding: "9px 13px",
    cursor: "pointer",
    fontSize: 13,
    fontFamily: "inherit"
  };

  const primary: any = { ...actionBtn, background: "#2b8bd8", color: "white" };
  const secondary: any = { ...actionBtn, background: "#263746", color: "#d8e4ef" };
  const danger: any = { ...actionBtn, background: "#482c35", color: "#ffb9c4" };
  const success: any = { ...actionBtn, background: "#21483f", color: "#a9ead4" };

  if (loading) {
    return (
      <main dir="rtl" style={{ ...page, display: "grid", placeItems: "center", padding: 24 }}>
        در حال بررسی ورود...
      </main>
    );
  }

  if (!admin) {
    return (
      <main
        dir="rtl"
        style={{
          ...page,
          display: "grid",
          placeItems: "center",
          padding: 20,
          background: "radial-gradient(circle at 50% 20%,#1b3850,#0e1621 60%)"
        }}
      >
        <form
          onSubmit={login}
          style={{
            ...card,
            width: "min(100%,390px)",
            padding: 28,
            boxShadow: "0 24px 80px #0006"
          }}
        >
          <div style={{ fontSize: 32, marginBottom: 8 }}>✉</div>
          <h1 style={{ margin: "0 0 8px" }}>حواشی</h1>
          <p style={{ color: "#91a4b7", marginTop: 0, marginBottom: 24 }}>ورود امن مدیران</p>

          <label>شناسه تلگرام</label>
          <input
            style={{ ...field, margin: "8px 0 16px" }}
            value={telegramId}
            onChange={e => setTelegramId(e.target.value)}
            inputMode="numeric"
            required
          />

          <label>کد شش‌رقمی</label>
          <input
            style={{ ...field, margin: "8px 0 16px", letterSpacing: 5, textAlign: "center" }}
            value={code}
            onChange={e => setCode(e.target.value)}
            inputMode="numeric"
            maxLength={6}
            required
          />

          {error && <p style={{ color: "#ff9ca8" }}>{error}</p>}

          <button style={{ ...primary, width: "100%", padding: 13 }} disabled={busy}>
            {busy ? "در حال ورود..." : "ورود به حواشی"}
          </button>
        </form>
      </main>
    );
  }

  const icons: Record<string, string> = {
    messages: "▤",
    users: "♙",
    award: "🏆",
    admins: "♧",
    archive: "▣",
    activity: "◷",
    download: "⇩"
  };

  return (
    <main dir="rtl" style={page}>
      <style>{`
        *{box-sizing:border-box}
        button,input,textarea,select{font-family:inherit}
        button:disabled{opacity:.45;cursor:not-allowed!important}

        .hv-shell{
          height:100vh;min-height:620px;
          display:grid;
          grid-template-columns:260px minmax(300px,390px) minmax(0,1fr);
          overflow:hidden;background:#0e1621
        }
        .hv-rail{
          background:#17212b;border-left:1px solid #263442;
          padding:16px 12px;display:flex;flex-direction:column;gap:8px
        }
        .hv-brand{
          display:flex;align-items:center;gap:10px;padding:8px 10px 18px;
          border-bottom:1px solid #263442;margin-bottom:8px
        }
        .hv-brandmark{
          width:38px;height:38px;border-radius:50%;background:#2b8bd8;
          display:grid;place-items:center;font-size:20px;color:#fff
        }
        .hv-nav{
          display:flex;align-items:center;gap:12px;padding:12px;
          border-radius:10px;color:#b6c5d3;cursor:pointer;
          border:0;background:transparent;text-align:right;font-size:14px
        }
        .hv-nav.active,.hv-nav:hover{background:#263746;color:#fff}
        .hv-nav-icon{width:22px;text-align:center;font-size:17px}
        .hv-list{
          background:#101a24;border-left:1px solid #263442;
          min-width:0;display:flex;flex-direction:column;overflow:hidden
        }
        .hv-listhead{padding:16px;border-bottom:1px solid #263442}
        .hv-listbody{overflow:auto;flex:1}
        .hv-conv{
          width:100%;border:0;border-bottom:1px solid #1d2b38;
          background:transparent;color:inherit;text-align:right;
          padding:12px;display:flex;gap:11px;align-items:center;
          cursor:pointer;min-height:76px
        }
        .hv-conv:hover{background:#1a2a38}
        .hv-conv.active{background:#263746}
        .hv-avatar{
          width:46px;height:46px;flex:0 0 46px;border-radius:50%;
          background:#315b76;color:#eaf5ff;display:grid;place-items:center;
          font-size:17px;font-weight:bold
        }
        .hv-convmeta{min-width:0;flex:1}
        .hv-convtitle{
          display:flex;align-items:center;justify-content:space-between;
          gap:8px;font-size:14px;font-weight:600
        }
        .hv-preview{
          font-size:12px;color:#91a4b7;white-space:nowrap;
          overflow:hidden;text-overflow:ellipsis;margin-top:7px
        }
        .hv-chat{
          display:flex;flex-direction:column;min-width:0;min-height:0;
          background:#0e1621;position:relative
        }
        .hv-chathead{
          min-height:66px;flex:0 0 auto;border-bottom:1px solid #263442;
          background:#17212b;display:flex;align-items:center;
          justify-content:space-between;padding:10px 18px;gap:12px
        }
        .hv-chatbody{
          flex:1;overflow:auto;padding:22px clamp(12px,4vw,54px);
          display:flex;flex-direction:column;gap:12px;
          background-color:#0e1621;
          background-image:radial-gradient(#263746 0.7px,transparent .7px);
          background-size:18px 18px
        }
        .hv-bubble{
          max-width:min(78%,620px);padding:10px 13px;
          border-radius:14px;line-height:1.9;white-space:pre-wrap;
          overflow-wrap:anywhere;box-shadow:0 2px 4px #0002
        }
        .hv-in{align-self:flex-start;background:#182533;border-bottom-right-radius:4px}
        .hv-out{align-self:flex-end;background:#214b68;border-bottom-left-radius:4px}
        .hv-composer{
          padding:12px 16px;background:#17212b;border-top:1px solid #263442;
          display:flex;align-items:flex-end;gap:9px
        }
        .hv-composer textarea{
          resize:vertical;min-height:44px;max-height:130px;flex:1;
          background:#101a24;color:#fff;border:1px solid #344454;
          border-radius:14px;padding:12px;outline:none
        }
        .hv-empty{margin:auto;text-align:center;color:#8296a9;padding:30px}
        .hv-tools{display:flex;gap:7px;align-items:center;flex-wrap:wrap}
        .hv-adminpage{
          padding:22px;overflow:auto;grid-column:2/4;background:#0e1621
        }
        .hv-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
        .hv-day{
          align-self:center;font-size:11px;color:#8296a9;
          background:#17212b;padding:5px 12px;border-radius:20px;
          margin:8px auto
        }
        .hv-messagegroup{
          display:flex;flex-direction:column;gap:8px;
          width:100%;margin-bottom:8px
        }
        @media(max-width:900px){
          .hv-shell{grid-template-columns:68px minmax(230px,320px) minmax(0,1fr)}
          .hv-rail{padding:12px 7px}
          .hv-brand{justify-content:center;padding:8px 0 16px}
          .hv-brandtext,.hv-navtext{display:none}
          .hv-nav{justify-content:center;padding:13px 5px}
          .hv-nav-icon{font-size:20px}
        }
        @media(max-width:650px){
          .hv-shell{
            height:100dvh;min-height:0;
            grid-template-columns:1fr;grid-template-rows:58px 1fr
          }
          .hv-rail{
            grid-row:1;flex-direction:row;align-items:center;
            padding:5px 8px;border-left:0;border-bottom:1px solid #263442;
            overflow-x:auto
          }
          .hv-brand{border:0;margin:0;padding:0 7px}
          .hv-brandmark{width:34px;height:34px}
          .hv-nav{padding:9px;min-width:40px}
          .hv-list{grid-row:2;border:0}
          .hv-shell.chat-open .hv-list{display:none}
          .hv-shell:not(.chat-open) .hv-chat{display:none}
          .hv-chat{grid-row:2}
          .hv-adminpage{grid-column:1;grid-row:2;padding:14px}
          .hv-chathead{min-height:58px}
          .hv-chatbody{padding:14px 10px}
          .hv-bubble{max-width:90%}
          .hv-composer{padding:8px}
          .hv-mobileback{display:inline-flex!important}
        }
        .hv-mobileback{display:none}
      `}</style>

      <div className={`hv-shell ${detail ? "chat-open" : ""}`}>
        <aside className="hv-rail">
          <div className="hv-brand">
            <div className="hv-brandmark">ح</div>
            <div className="hv-brandtext">
              <strong>حواشی</strong>
              <div style={{ fontSize: 11, color: "#91a4b7", marginTop: 4 }}>
                {owner ? "مالک اصلی" : "مدیر پنل"}
              </div>
            </div>
          </div>

          {nav.map(([key, title, icon]) => (
            <button
              key={key}
              className={`hv-nav ${tab === key ? "active" : ""}`}
              onClick={() => {
                setTab(key);
                setDetail(null);
                setThread([]);
                setDetailId(null);
                activeUserRef.current = null;
                unreadBoundaryRef.current = null;
                setUnreadBoundaryId(null);
                setError("");
                setNotice("");
              }}
            >
              <span className="hv-nav-icon">{icons[icon]}</span>
              <span className="hv-navtext">{title}</span>
              {key === "messages" && statusCounts.new > 0 && (
                <span style={{ marginRight: "auto", minWidth: 21, padding: "2px 6px", borderRadius: 12, background: "#d94f62", color: "white", fontSize: 10, textAlign: "center" }}>
                  {statusCounts.new > 99 ? "۹۹+" : statusCounts.new.toLocaleString("fa-IR")}
                </span>
              )}
            </button>
          ))}

          <div style={{ marginTop: "auto", padding: "10px 8px", borderTop: "1px solid #263442", fontSize: 11, color: "#8296a9" }}>
            دیتابیس {loaderData.dbConnected ? "● متصل" : "● قطع"}
            <button
              onClick={logout}
              className="hv-nav"
              style={{ width: "100%", marginTop: 8, color: "#ffb9c4" }}
            >
              <span className="hv-nav-icon">⇥</span>
              <span className="hv-navtext">خروج از حساب</span>
            </button>
          </div>
        </aside>

        {tab === "messages" ? (
          <>
            <section className="hv-list">
              <div className="hv-listhead">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 13 }}>
                  <strong style={{ fontSize: 19 }}>گفتگوها</strong>
                  <span style={{ fontSize: 11, color: "#91a4b7" }}>
                    {total.toLocaleString("fa-IR")} · جدید {statusCounts.new.toLocaleString("fa-IR")}
                  </span>
                </div>

                <input
                  style={field}
                  placeholder="جست‌وجوی متن، نام، نام خانوادگی، آیدی یا شناسه تلگرام"
                  value={query}
                  onChange={e => {
                    setOffset(0);
                    setQuery(e.target.value);
                  }}
                />

                <div className="hv-row" style={{ marginTop: 9 }}>
                  <button style={secondary} onClick={enableNotifications} title="فعال‌کردن اعلان مرورگر">
                    {notificationsEnabled ? "اعلان فعال است" : "فعال‌سازی اعلان"}
                  </button>
                  <span style={{ fontSize: 11, color: "#91a4b7" }}>تازه‌سازی خودکار هر ۷ ثانیه</span>
                </div>

                {notificationText && (
                  <div style={{ marginTop: 9, padding: "8px 10px", borderRadius: 8, background: "#21483f", color: "#a9ead4", fontSize: 12 }}>
                    {notificationText}
                  </div>
                )}

                <div className="hv-row" style={{ marginTop: 9 }}>
                  <select
                    style={{ ...field, padding: 9, fontSize: 12 }}
                    value={status}
                    onChange={e => {
                      setOffset(0);
                      setStatus(e.target.value);
                    }}
                  >
                    <option value="">همه گفتگوها</option>
                    {["new", "read", "needs_review", "archived"].map(x => (
                      <option key={x} value={x}>{label(x)} · {(statusCounts as any)[x].toLocaleString("fa-IR")}</option>
                    ))}
                  </select>

                  <button
                    style={secondary}
                    onClick={() => loadMessages().catch(e => setError(e.message))}
                  >
                    ↻
                  </button>
                </div>
              </div>

              <div className="hv-listbody">
                {conversations.length === 0 ? (
                  <div className="hv-empty">گفتگویی پیدا نشد.</div>
                ) : (
                  conversations.map(m => (
                    <button
                      key={m.user_id}
                      className={`hv-conv ${detail?.message.user_id === m.user_id ? "active" : ""}`}
                      onClick={() => {
                        setError("");
                        setNotice("");
                        loadConversation(m.user_id, m.id).catch(e => setError(e.message));
                      }}
                    >
                      <div className="hv-avatar">
                        {(m.first_name || "؟").slice(0, 1)}
                      </div>

                      <div className="hv-convmeta">
                        <div className="hv-convtitle">
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {[m.first_name, m.last_name].filter(Boolean).join(" ") || "کاربر بدون نام"}
                          </span>
                          <small style={{ fontSize: 10, color: "#8296a9", fontWeight: 400 }}>
                            {date(m.created_at)}
                          </small>
                        </div>

                        <div className="hv-preview">
                          {m.text_content || m.caption || ({
                            photo: "📷 عکس",
                            video: "🎬 ویدیو",
                            voice: "🎤 پیام صوتی",
                            audio: "🎵 فایل صوتی",
                            document: "📎 فایل",
                            animation: "GIF",
                            sticker: "استیکر"
                          } as any)[m.message_type] || "پیام جدید"}
                        </div>

                        <div style={{ fontSize: 10, color: m.status === "new" ? "#62b8f4" : "#8296a9", marginTop: 5 }}>
                          {label(m.status)}
                          {m.username ? ` · @${m.username}` : ""}
                        </div>
                      </div>
                    </button>
                  ))
                )}
              </div>

              <div style={{ padding: 10, borderTop: "1px solid #263442", display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11, color: "#91a4b7" }}>
                <button
                  style={secondary}
                  disabled={offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - 100))}
                >
                  قبلی
                </button>

                <span>
                  {messages.length
                    ? `${(offset + 1).toLocaleString("fa-IR")}–${(offset + messages.length).toLocaleString("fa-IR")}`
                    : "۰"}
                </span>

                <button
                  style={secondary}
                  disabled={offset + messages.length >= total}
                  onClick={() => setOffset(offset + 100)}
                >
                  بعدی
                </button>
              </div>
            </section>

            <section className="hv-chat">
              {!detail ? (
                <div className="hv-empty">
                  <div style={{ fontSize: 48, marginBottom: 12 }}>✉</div>
                  <strong style={{ fontSize: 18, color: "#d5e2ed" }}>حواشی</strong>
                  <p>برای شروع، یک گفتگو را از فهرست انتخاب کنید.</p>
                </div>
              ) : (
                <>
                  <header className="hv-chathead">
                    <div style={{ display: "flex", alignItems: "center", gap: 11, minWidth: 0 }}>
                      <button
                        className="hv-mobileback"
                        style={secondary}
                        onClick={() => {
                          setDetail(null);
                          setThread([]);
                          setDetailId(null);
                          activeUserRef.current = null;
                          unreadBoundaryRef.current = null;
                          setUnreadBoundaryId(null);
                        }}
                      >
                        ‹
                      </button>

                      <div className="hv-avatar" style={{ width: 40, height: 40, flexBasis: 40 }}>
                        {(activeMessage?.first_name || "؟").slice(0, 1)}
                      </div>

                      <div style={{ minWidth: 0 }}>
                        <strong>{selectedName}</strong>
                        <div style={{ fontSize: 11, color: "#91a4b7", marginTop: 4 }}>
                          {activeMessage?.username ? `@${activeMessage.username} · ` : ""}
                          {activeMessage?.telegram_id}
                        </div>
                      </div>
                    </div>

                    <div className="hv-tools">
                      <button
                        style={secondary}
                        onClick={() => changeStatus(activeMessage!.id, "read")}
                      >
                        خوانده شد
                      </button>

                      <button
                        style={secondary}
                        onClick={() => changeStatus(activeMessage!.id, "archived")}
                      >
                        بایگانی
                      </button>

                      <button
                        style={activeMessage?.is_blocked ? success : danger}
                        onClick={() => blockUser(activeMessage!.user_id, !activeMessage?.is_blocked)}
                      >
                        {activeMessage?.is_blocked ? "رفع مسدودی" : "مسدودسازی"}
                      </button>

                      <button
                        style={secondary}
                        onClick={() => register(activeMessage!.id)}
                        disabled={busy}
                        title="فقط ثبت انتشار دستی؛ ارسال به کانال انجام نمی‌شود"
                      >
                        ثبت انتشار دستی
                      </button>
                    </div>
                  </header>

                  {reputation && (
                    <div style={{ padding: "12px 16px", background: "#17212b", borderBottom: "1px solid #263442", display: "flex", flexWrap: "wrap", gap: 14, alignItems: "center" }}>
                      <strong style={{ color: "#f5d58b" }}>⭐ {Number(reputation.total_score || 0).toLocaleString("fa-IR")} امتیاز</strong>
                      <span style={{ fontSize: 12, color: "#b8c9d8" }}>🎖 {reputation.level}</span>
                      <span style={{ fontSize: 12, color: "#91a4b7" }}>{Number(reputation.scored_messages || 0).toLocaleString("fa-IR")} گزارش امتیازگرفته</span>
                      <span style={{ fontSize: 12, color: "#a9d6bd" }}>🏅 {(reputation.badges || []).map((b: any) => b.title).join("، ") || "هنوز نشانی ندارد"}</span>
                    </div>
                  )}

                  <div className="hv-chatbody" ref={chatBodyRef}>
                    <div className="hv-day">
                      تاریخچه کامل · {thread.length.toLocaleString("fa-IR")} پیام دریافتی
                    </div>

                    {thread.map(item => (
                      <div className="hv-messagegroup" key={item.message.id}>
                        {unreadBoundaryId === item.message.id && (
                          <div style={{ display: "flex", alignItems: "center", gap: 10, margin: "14px 0 10px", color: "#75bdf0", fontSize: 12, fontWeight: 700 }}>
                            <span style={{ flex: 1, height: 1, background: "#347da8" }} />
                            <span>پیام‌های جدید</span>
                            <span style={{ flex: 1, height: 1, background: "#347da8" }} />
                          </div>
                        )}
                        <div className="hv-day">
                          {date(item.message.created_at)} · پیام دریافتی #{item.message.id}
                        </div>

                        <div className="hv-bubble hv-in">
                          <div style={{ fontSize: 10, color: "#8db9d8", marginBottom: 4 }}>
                            کاربر · {label(item.message.status)}
                          </div>

                          {item.message.text_content || item.message.caption || "پیام رسانه‌ای"}

                          {item.media.map(x => (
                            <Media key={x.id} item={x} />
                          ))}

                          {item.message.reply_to_post_number != null && (
                            <div style={{ fontSize: 11, color: "#a9cce4", marginTop: 7 }}>
                              شماره پست مورد اشاره: {item.message.reply_to_post_number}
                            </div>
                          )}
                        </div>

                        <div style={{ ...card, padding: 10, margin: "7px 0", display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, maxWidth: 560 }}>
                          <strong style={{ fontSize: 12, color: "#f5d58b" }}>⭐ امتیاز گزارش</strong>
                          <select
                            style={{ ...field, width: 105, padding: 7 }}
                            value={scoreDrafts[item.message.id]?.score ?? String(item.message.reputation_score ?? 0)}
                            onChange={e => setScoreDrafts(prev => ({ ...prev, [item.message.id]: { score: e.target.value, decision: prev[item.message.id]?.decision ?? item.message.reputation_decision ?? "unused" } }))}
                          >
                            {Array.from({ length: 11 }, (_, n) => <option key={n} value={String(n)}>{n} امتیاز</option>)}
                          </select>
                          <select
                            style={{ ...field, width: 155, padding: 7 }}
                            value={scoreDrafts[item.message.id]?.decision ?? item.message.reputation_decision ?? "unused"}
                            onChange={e => setScoreDrafts(prev => ({ ...prev, [item.message.id]: { score: prev[item.message.id]?.score ?? String(item.message.reputation_score ?? 0), decision: e.target.value } }))}
                          >
                            <option value="unused">استفاده نشده</option>
                            <option value="published">منتشر شده</option>
                            <option value="analysis">استفاده تحلیلی</option>
                          </select>
                          <button style={primary} disabled={busy} onClick={() => saveScore(item.message.id)}>
                            {item.message.reputation_score === null || item.message.reputation_score === undefined ? "ثبت امتیاز" : "ذخیره تغییرات"}
                          </button>
                          {item.message.reputation_score !== null && item.message.reputation_score !== undefined && (
                            <span style={{ fontSize: 11, color: "#a9d6bd" }}>امتیاز فعلی: {item.message.reputation_score}/۱۰</span>
                          )}
                        </div>

                        {item.replies.map(r => (
                          <div key={r.id} className="hv-bubble hv-out">
                            <div style={{ fontSize: 10, color: "#a8d9f7", marginBottom: 4 }}>
                              پاسخ مدیر · {date(r.created_at)}
                            </div>

                            {r.reply_text}

                            {r.media?.map(x => (
                              <Media key={x.id} item={x} reply />
                            ))}
                          </div>
                        ))}

                        {item.reviews.length > 0 && (
                          <div style={{ alignSelf: "center", fontSize: 11, color: "#aab9c6", background: "#17212b", padding: "8px 12px", borderRadius: 10 }}>
                            سوابق بررسی: {item.reviews.map((r: any) => label(r.decision)).join("، ")}
                          </div>
                        )}

                        {item.message.status === "needs_review" && (
                          <div style={{ display: "flex", flexDirection: "column", gap: 7, maxWidth: 420 }}>
                            <input
                              style={field}
                              placeholder="یادداشت بررسی (اختیاری)"
                              value={note}
                              onChange={e => setNote(e.target.value)}
                            />
                            <div className="hv-row">
                              <button style={success} disabled={busy} onClick={() => review(item.message.id, "approved")}>
                                تأیید
                              </button>
                              <button style={danger} disabled={busy} onClick={() => review(item.message.id, "rejected")}>
                                رد
                              </button>
                              <button style={secondary} disabled={busy} onClick={() => review(item.message.id, "needs_review")}>
                                نیازمند بررسی
                              </button>
                            </div>
                          </div>
                        )}

                        {item.publication && (
                          <div className="hv-day">
                            ثبت انتشار دستی · شماره {item.publication.post_number}
                          </div>
                        )}
                      </div>
                    ))}

                    {thread.length === 0 && (
                      <div className="hv-empty">پیامی برای این کاربر پیدا نشد.</div>
                    )}
                  </div>

                  <div style={{ padding: "12px 16px", borderTop: "1px solid #263442", background: "#121d28", display: "grid", gap: 8 }}>
                    <strong style={{ fontSize: 13 }}>اعطای نشان افتخار</strong>
                    <div className="hv-row">
                      <input style={{ ...field, flex: 1, minWidth: 130 }} value={badgeTitle} onChange={e => setBadgeTitle(e.target.value)} placeholder="عنوان نشان" />
                      <input style={{ ...field, flex: 1, minWidth: 130 }} value={badgeKey} onChange={e => setBadgeKey(e.target.value)} placeholder="شناسه یکتا" />
                    </div>
                    <div className="hv-row">
                      <input style={{ ...field, flex: 1 }} value={badgeDescription} onChange={e => setBadgeDescription(e.target.value)} placeholder="دلیل اعطای نشان" />
                      <button style={success} disabled={busy || !badgeKey.trim() || !badgeTitle.trim() || !badgeDescription.trim()} onClick={awardBadge}>اعطای نشان</button>
                    </div>
                  </div>

                  <div className="hv-composer">
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      <label
                        title="پیوست رسانه"
                        style={{ ...secondary, padding: "11px 13px", cursor: "pointer", textAlign: "center" }}
                      >
                        ＋
                        <input
                          type="file"
                          style={{ display: "none" }}
                          onChange={e => {
                            const file = e.target.files?.[0] || null;
                            setReplyFile(file);

                            if (file) {
                              setReplyType(
                                file.type.startsWith("image/") ? "photo" :
                                file.type.startsWith("video/") ? "video" :
                                file.type.startsWith("audio/") ? "audio" :
                                "document"
                              );
                            }
                          }}
                        />
                      </label>

                      <button
                        style={secondary}
                        title="تازه‌سازی تاریخچه گفتگو"
                        onClick={() => loadConversation(activeMessage!.user_id).catch(e => setError(e.message))}
                      >
                        ↻
                      </button>
                    </div>

                    <div style={{ flex: 1, minWidth: 0, display: "grid", gap: 7 }}>
                      {replyFile && (
                        <div style={{ fontSize: 12, color: "#9ecff0" }}>
                          پیوست: {replyFile.name}

                          <button
                            style={{ ...danger, padding: "3px 7px" }}
                            onClick={() => setReplyFile(null)}
                          >
                            حذف
                          </button>

                          <input
                            style={{ ...field, padding: 7 }}
                            placeholder="توضیح فایل (اختیاری)"
                            value={replyCaption}
                            onChange={e => setReplyCaption(e.target.value)}
                          />
                        </div>
                      )}

                      <textarea
                        value={replyText}
                        onChange={e => setReplyText(e.target.value)}
                        placeholder="پیام بنویسید..."
                        maxLength={4096}
                        onKeyDown={e => {
                          if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault();
                            if (replyText.trim()) sendText(activeMessage!.id);
                          }
                        }}
                      />
                    </div>

                    {replyFile ? (
                      <button
                        style={primary}
                        disabled={busy}
                        onClick={() => sendFile(activeMessage!.id)}
                      >
                        ارسال فایل
                      </button>
                    ) : (
                      <button
                        style={primary}
                        disabled={busy || !replyText.trim()}
                        onClick={() => sendText(activeMessage!.id)}
                      >
                        ارسال
                      </button>
                    )}
                  </div>
                </>
              )}

              {(error || notice) && (
                <div
                  style={{
                    padding: "8px 14px",
                    background: error ? "#482c35" : "#21483f",
                    color: error ? "#ffb9c4" : "#a9ead4",
                    fontSize: 12
                  }}
                >
                  {error || notice}
                </div>
              )}
            </section>
          </>
        ) : (
          <section className="hv-adminpage">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 20 }}>
              <div>
                <h2 style={{ margin: "0 0 6px" }}>
                  {nav.find(x => x[0] === tab)?.[1] || "مدیریت"}
                </h2>
                <small style={{ color: "#91a4b7" }}>
                  حواشی · {owner ? "مالک اصلی" : "مدیر"}
                </small>
              </div>

              {(error || notice) && (
                <span style={{ color: error ? "#ff9ca8" : "#8fe0bd" }}>
                  {error || notice}
                </span>
              )}
            </div>

            {tab === "users" && (
              <section style={{ display: "grid", gap: 12, maxWidth: 900 }}>
                <div style={{ ...card, padding: 14 }}>
                  <input
                    style={field}
                    placeholder="جست‌وجوی کاربر"
                    value={userQuery}
                    onChange={e => setUserQuery(e.target.value)}
                  />

                  <button
                    style={{ ...primary, marginTop: 9 }}
                    onClick={() => loadUsers().catch(e => setError(e.message))}
                  >
                    جست‌وجو
                  </button>
                </div>

                {users.map(u => (
                  <div key={u.id} style={{ ...card, padding: 16 }}>
                    <strong>
                      {[u.first_name, u.last_name].filter(Boolean).join(" ") || "بدون نام"}
                    </strong>

                    <p style={{ color: "#91a4b7", fontSize: 13 }}>
                      شناسه {u.telegram_id} · @{u.username || "—"} · {u.message_count} پیام · {u.is_blocked ? "مسدود" : "فعال"}
                    </p>

                    <button
                      style={primary}
                      onClick={() => action(async () => {
                        const d: any = await api(`/api/users/${u.id}`);
                        setSelectedUser(d.user);
                        setNotice(`تعداد پیام‌های این کاربر: ${d.messages.length}`);
                      })}
                    >
                      نمایش کاربر
                    </button>

                    <button
                      style={u.is_blocked ? success : danger}
                      onClick={() => blockUser(u.id, !u.is_blocked)}
                    >
                      {u.is_blocked ? "رفع مسدودی" : "مسدود کردن"}
                    </button>

                    <button
                      style={secondary}
                      onClick={() => {
                        setTab("messages");
                        loadConversation(u.id).catch(e => setError(e.message));
                      }}
                    >
                      باز کردن گفتگو
                    </button>
                  </div>
                ))}

                {selectedUser && (
                  <pre style={{ ...card, padding: 16, whiteSpace: "pre-wrap" }}>
                    {JSON.stringify(selectedUser, null, 2)}
                  </pre>
                )}
              </section>
            )}

            {tab === "reputation" && (
              <section style={{ display: "grid", gap: 12, maxWidth: 1000 }}>
                <div style={{ ...card, padding: 16 }}>
                  <h3 style={{ marginTop: 0 }}>🏆 باشگاه خبرنگاران حواشی</h3>
                  <p style={{ color: "#aebdca", fontSize: 13, lineHeight: 1.9, marginBottom: 0 }}>
                    امتیاز هر گزارش فقط یک‌بار در مجموع محاسبه می‌شود؛ ویرایش امتیاز، سابقه قبلی را پاک نمی‌کند. رتبه‌ها بر اساس مجموع امتیاز نهایی گزارش‌ها هستند.
                  </p>
                </div>
                <div style={{ ...card, padding: 16 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                    <h3 style={{ margin: 0 }}>جدول رتبه‌بندی</h3>
                    <button style={secondary} onClick={() => loadLeaderboard().catch(e => setError(e.message))}>به‌روزرسانی</button>
                  </div>
                  {leaderboard.length === 0 ? <p style={{ color: "#91a4b7" }}>هنوز امتیازی ثبت نشده است.</p> : leaderboard.map((u, i) => (
                    <div key={u.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 0", borderBottom: "1px solid #263442" }}>
                      <strong style={{ color: "#f5d58b", width: 28 }}>#{(i + 1).toLocaleString("fa-IR")}</strong>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <button
                          type="button"
                          onClick={() => openLeaderboardProfile(Number(u.id))}
                          style={{ padding: 0, border: 0, background: "transparent", color: "#7db8ff", cursor: "pointer", font: "inherit", fontWeight: 700, textAlign: "right", textDecoration: "underline" }}
                          title="مشاهده پروفایل خبرنگار"
                        >
                          {u.telegram_id || "شناسه ثبت نشده"}
                        </button>
                        <div style={{ color: "#91a4b7", fontSize: 11 }}>{u.level} · {Number(u.scored_messages || 0).toLocaleString("fa-IR")} گزارش امتیازگرفته</div>
                      </div>
                      <strong>{Number(u.total_score || 0).toLocaleString("fa-IR")} ⭐</strong>
                    </div>
                  ))}
                </div>
                {leaderboardProfile && (
                  <div style={{ ...card, padding: 16, display: "grid", gap: 10 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                      <h3 style={{ margin: 0 }}>پروفایل خبرنگار</h3>
                      <button style={secondary} onClick={() => setLeaderboardProfile(null)}>بستن</button>
                    </div>
                    <strong style={{ fontSize: 18 }}>{leaderboardProfile.user?.telegram_id || "شناسه ثبت نشده"}</strong>
                    <div style={{ color: "#aebdca", fontSize: 13 }}>
                      نام: {[leaderboardProfile.user?.first_name, leaderboardProfile.user?.last_name].filter(Boolean).join(" ") || "ثبت نشده"}
                      {leaderboardProfile.user?.username ? ` · @${leaderboardProfile.user.username}` : ""}
                    </div>
                    <div>⭐ مجموع امتیاز: {Number(leaderboardProfile.total_score || 0).toLocaleString("fa-IR")}</div>
                    <div>🎖 سطح: {leaderboardProfile.level || "—"}</div>
                    <div>📰 گزارش‌های امتیازگرفته: {Number(leaderboardProfile.scored_messages || 0).toLocaleString("fa-IR")}</div>
                    <div>
                      <strong>نشان‌ها</strong>
                      <div style={{ color: "#aebdca", fontSize: 13, marginTop: 6 }}>
                        {(leaderboardProfile.badges || []).length
                          ? leaderboardProfile.badges.map((b: any) => b.title).join(" · ")
                          : "هنوز نشانی دریافت نکرده است."}
                      </div>
                    </div>
                    <div>
                      <button style={primary} onClick={() => openLeaderboardConversation(Number(leaderboardProfile.user.id)).catch(e => setError(e.message))}>
                        باز کردن گفت‌وگو
                      </button>
                    </div>
                  </div>
                )}
              </section>
            )}

            {tab === "admins" && owner && (
              <section style={{ ...card, padding: 18, maxWidth: 800 }}>
                <h3>افزودن مدیر</h3>

                <div className="hv-row">
                  <input
                    style={{ ...field, flex: 1, minWidth: 220 }}
                    placeholder="شناسه تلگرام مدیر"
                    value={newAdmin}
                    onChange={e => setNewAdmin(e.target.value)}
                  />

                  <button style={primary} onClick={addAdmin}>
                    افزودن مدیر
                  </button>
                </div>

                <h3 style={{ marginTop: 28 }}>مدیران ثبت‌شده</h3>

                {admins.map(a => (
                  <div
                    key={a.telegram_id}
                    className="hv-row"
                    style={{ justifyContent: "space-between", borderTop: "1px solid #263442", padding: "14px 0" }}
                  >
                    <span>
                      {a.telegram_id} · {a.role === "owner" ? "مالک" : "مدیر"} · {a.is_active ? "فعال" : "غیرفعال"}
                    </span>

                    {a.role !== "owner" && (
                      <button
                        style={a.is_active ? danger : success}
                        onClick={() => toggleAdmin(a.telegram_id, !a.is_active)}
                      >
                        {a.is_active ? "غیرفعال‌سازی" : "فعال‌سازی"}
                      </button>
                    )}
                  </div>
                ))}
              </section>
            )}

            {tab === "publications" && owner && (
              <section style={{ display: "grid", gap: 10, maxWidth: 900 }}>
                {publications.map(p => (
                  <div key={p.post_number} style={{ ...card, padding: 16 }}>
                    <strong>شماره {p.post_number}</strong>
                    <p>{p.text_content || p.caption || "بدون متن"}</p>
                    <small style={{ color: "#91a4b7" }}>
                      پیام #{p.message_id} · {date(p.published_at)}
                    </small>
                  </div>
                ))}
              </section>
            )}

            {tab === "logs" && owner && (
              <section style={{ display: "grid", gap: 8, maxWidth: 900 }}>
                {logs.map(l => (
                  <div key={l.id} style={{ ...card, padding: 14 }}>
                    <strong>{l.action}</strong>
                    <p style={{ fontSize: 13 }}>{l.details}</p>
                    <small style={{ color: "#91a4b7" }}>
                      {l.admin_telegram_id} · {date(l.created_at)}
                    </small>
                  </div>
                ))}
              </section>
            )}

            {tab === "export" && owner && (
              <section style={{ ...card, padding: 18, maxWidth: 800 }}>
                <h3>دریافت پشتیبان</h3>
                <p style={{ color: "#91a4b7", lineHeight: 2 }}>
                  نسخه JSON شامل کاربران، پیام‌ها، رسانه‌ها، پاسخ‌ها، بررسی‌ها، مدیران و گزارش‌هاست. اطلاعات نشست و هش کدهای ورود صادر نمی‌شود.
                </p>

                <div className="hv-row">
                  <a href="/api/export?format=json" style={{ ...primary, textDecoration: "none" }}>
                    دانلود پشتیبان JSON
                  </a>

                  <a href="/api/export?format=csv" style={{ ...secondary, textDecoration: "none" }}>
                    دانلود پیام‌ها CSV
                  </a>
                </div>
              </section>
            )}
          </section>
        )}
      </div>
    </main>
  );
}
