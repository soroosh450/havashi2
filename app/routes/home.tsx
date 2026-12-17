import { useCallback, useEffect, useMemo, useState } from "react";
import type { Route } from "./+types/home";

type Admin = { telegram_id: string; role: "owner" | "admin" };
type MediaItem = { id: number; media_type: string; file_name?: string|null; mime_type?: string|null; file_size?: number|null };
type Message = {
  id:number; user_id:number; message_type:string; text_content:string|null; caption:string|null;
  status:string; created_at:string; reply_to_post_number:number|null; telegram_id:string;
  first_name:string|null; last_name:string|null; username:string|null; is_blocked?:number;
  media:MediaItem[]; reply_count?:number; media_count?:number;
};
type Reply = { id:number; reply_text:string|null; admin_telegram_id:string; created_at:string; media:MediaItem[] };
type Detail = { message:Message; media:MediaItem[]; replies:Reply[]; reviews:any[]; publication:any|null };

export function meta({}:Route.MetaArgs){return [{title:"حواشی | پنل مدیریت"},{name:"description",content:"پنل مدیریت رسانه حواشی"}];}
export async function loader({context}:Route.LoaderArgs){
  let dbConnected=false;
  try{const r=await context.cloudflare.env.DB.prepare("SELECT 1 AS ok").first<{ok:number}>();dbConnected=r?.ok===1;}catch{}
  return {dbConnected};
}
const panel:any={background:"#1b2330",border:"1px solid #293647",borderRadius:12,padding:16};
const input:any={width:"100%",boxSizing:"border-box" as const,padding:11,borderRadius:8,border:"1px solid #39475a",background:"#101923",color:"#fff",fontSize:15};
const btn:any={padding:"10px 13px",border:0,borderRadius:8,cursor:"pointer",fontSize:13};
const blue={...btn,background:"#2563eb",color:"#fff"};
const muted={...btn,background:"#263b59",color:"#bfdbfe"};
const red={...btn,background:"#482323",color:"#fecaca"};
const green={...btn,background:"#174b3d",color:"#a7f3d0"};
function date(v:string){const d=new Date(v.replace(" ","T")+(v.includes("Z")?"":"Z"));return isNaN(d.getTime())?v:d.toLocaleString("fa-IR",{dateStyle:"short",timeStyle:"short"});}
function size(v?:number|null){if(!v)return "";return v<1024?`${v} بایت`:v<1048576?`${(v/1024).toFixed(1)} کیلوبایت`:`${(v/1048576).toFixed(2)} مگابایت`;}
function label(v:string){return ({new:"جدید",read:"خوانده‌شده",archived:"بایگانی",needs_review:"نیازمند بررسی",approved:"تأییدشده",rejected:"ردشده"} as Record<string,string>)[v]||v;}
function Media({item,reply=false}:{item:MediaItem;reply?:boolean}){
  const url=`/api/${reply?"reply-media":"media"}/${item.id}`,mime=item.mime_type||"",type=item.media_type;
  const image=type==="photo"||(type==="sticker"&&mime.startsWith("image/"))||(type==="document"&&mime.startsWith("image/"));
  const video=["video","video_note","animation"].includes(type)||(type==="document"&&mime.startsWith("video/"));
  const audio=["voice","audio"].includes(type)||(type==="document"&&mime.startsWith("audio/"));
  return <div style={{background:"#101923",padding:10,borderRadius:9,marginTop:9}}>
    <div style={{fontSize:12,color:"#94a3b8",marginBottom:7}}>{type} · {size(item.file_size)} · {item.file_name||""}</div>
    {image?<a href={url} target="_blank" rel="noreferrer"><img src={url} loading="lazy" alt="" style={{maxWidth:"100%",maxHeight:360,display:"block",margin:"auto",objectFit:"contain"}}/></a>
    :video?<video src={url} controls playsInline preload="metadata" style={{width:"100%",maxHeight:360}}/>
    :audio?<audio src={url} controls style={{width:"100%"}}/>
    :<a href={url} style={{color:"#93c5fd"}}>دریافت فایل</a>}
  </div>;
}
async function api(url:string,options:RequestInit={}){
  const response=await fetch(url,{credentials:"same-origin",...options});
  const type=response.headers.get("content-type")||"";
  if(!type.includes("application/json")){if(!response.ok)throw new Error(`خطای سرور (${response.status})`);return response;}
  const data=await response.json();
  if(!response.ok||data.success!==true)throw new Error(data.error||"درخواست ناموفق بود.");
  return data;
}
export default function Home({loaderData}:Route.ComponentProps){
  const [admin,setAdmin]=useState<Admin|null>(null),[loading,setLoading]=useState(true);
  const [telegramId,setTelegramId]=useState(""),[code,setCode]=useState(""),[error,setError]=useState(""),[busy,setBusy]=useState(false);
  const [tab,setTab]=useState("messages"),[messages,setMessages]=useState<Message[]>([]),[total,setTotal]=useState(0);
  const [offset,setOffset]=useState(0),[status,setStatus]=useState(""),[query,setQuery]=useState(""),[from,setFrom]=useState(""),[to,setTo]=useState("");
  const [detail,setDetail]=useState<Detail|null>(null),[detailId,setDetailId]=useState<number|null>(null);
  const [replyText,setReplyText]=useState(""),[replyFile,setReplyFile]=useState<File|null>(null),[replyCaption,setReplyCaption]=useState(""),[replyType,setReplyType]=useState("document");
  const [note,setNote]=useState(""),[notice,setNotice]=useState(""),[users,setUsers]=useState<any[]>([]),[userQuery,setUserQuery]=useState("");
  const [selectedUser,setSelectedUser]=useState<any|null>(null),[admins,setAdmins]=useState<any[]>([]),[newAdmin,setNewAdmin]=useState("");
  const [publications,setPublications]=useState<any[]>([]),[logs,setLogs]=useState<any[]>([]);
  const owner=admin?.role==="owner";
  const loadMessages=useCallback(async()=>{
    const p=new URLSearchParams({limit:"30",offset:String(offset)});
    if(status)p.set("status",status);if(query)p.set("q",query);if(from)p.set("from",from);if(to)p.set("to",to);
    const d:any=await api(`/api/messages?${p}`);setMessages(d.messages);setTotal(d.total||0);
  },[offset,status,query,from,to]);
  const loadDetail=useCallback(async(id:number)=>{
    const d:any=await api(`/api/messages/${id}`);setDetail(d);setDetailId(id);
  },[]);
  const loadUsers=useCallback(async()=>{const d:any=await api(`/api/users?limit=100&q=${encodeURIComponent(userQuery)}`);setUsers(d.users||[]);},[userQuery]);
  const loadOwnerData=useCallback(async()=>{
    if(!owner)return;
    const [a,p,l]:any[]=await Promise.all([api("/api/admins"),api("/api/publications"),api("/api/admin-logs")]);
    setAdmins(a.admins||[]);setPublications(p.publications||[]);setLogs(l.logs||[]);
  },[owner]);
  useEffect(()=>{(async()=>{try{const d:any=await api("/api/auth/me");setAdmin(d.admin);}catch{setAdmin(null);}finally{setLoading(false);}})();},[]);
  useEffect(()=>{if(admin&&tab==="messages")loadMessages().catch(e=>setError(e.message));},[admin,tab,loadMessages]);
  useEffect(()=>{if(admin&&tab==="users")loadUsers().catch(e=>setError(e.message));},[admin,tab,loadUsers]);
  useEffect(()=>{if(admin&&["admins","publications","logs"].includes(tab))loadOwnerData().catch(e=>setError(e.message));},[admin,tab,loadOwnerData]);
  async function login(e:React.FormEvent){e.preventDefault();setBusy(true);setError("");try{const d:any=await api("/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({telegram_id:telegramId.trim(),code:code.trim()})});setAdmin(d.admin);setCode("");}catch(e:any){setError(e.message);}finally{setBusy(false);}}
  async function logout(){try{await api("/api/auth/logout",{method:"POST"});}finally{setAdmin(null);setMessages([]);setDetail(null);}}
  async function action(fn:()=>Promise<any>){setBusy(true);setError("");setNotice("");try{await fn();}catch(e:any){setError(e.message||"خطا");}finally{setBusy(false);}}
  async function changeStatus(id:number,value:string){await action(async()=>{await api(`/api/messages/${id}/status`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({status:value})});await loadMessages();if(detailId===id)await loadDetail(id);setNotice("وضعیت پیام تغییر کرد.");});}
  async function review(id:number,decision:string){await action(async()=>{await api(`/api/messages/${id}/review`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({decision,note})});setNote("");await loadMessages();await loadDetail(id);setNotice("نتیجه بررسی ثبت شد.");});}
  async function sendText(id:number){if(!replyText.trim())return;await action(async()=>{await api(`/api/messages/${id}/reply`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({text:replyText})});setReplyText("");await loadDetail(id);setNotice("پاسخ خصوصی ارسال شد.");});}
  async function sendFile(id:number){if(!replyFile)return;await action(async()=>{const f=new FormData();f.set("file",replyFile);f.set("caption",replyCaption);f.set("media_type",replyType);await api(`/api/messages/${id}/reply-media`,{method:"POST",body:f});setReplyFile(null);setReplyCaption("");await loadDetail(id);setNotice("رسانه ارسال و در تاریخچه ثبت شد.");});}
  async function register(id:number){await action(async()=>{const d:any=await api(`/api/messages/${id}/register-publication`,{method:"POST"});await loadDetail(id);await loadMessages();setNotice(d.already_registered?`قبلاً با شماره ${d.post_number} ثبت شده.`:`انتشار دستی با شماره ${d.post_number} ثبت شد. هیچ پیامی به کانال ارسال نشد.`);});}
  async function blockUser(id:number,blocked:boolean){await action(async()=>{await api(`/api/users/${id}/block`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({blocked})});await loadUsers();if(selectedUser?.id===id)setSelectedUser({...selectedUser,is_blocked:blocked?1:0});});}
  async function addAdmin(){await action(async()=>{await api("/api/admins",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({telegram_id:newAdmin})});setNewAdmin("");await loadOwnerData();});}
  async function toggleAdmin(id:string,active:boolean){await action(async()=>{await api(`/api/admins/${id}`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({is_active:active})});await loadOwnerData();});}
  const nav=[["messages","صندوق پیام‌ها"],["users","کاربران"],...(owner?[["admins","مدیران"],["publications","آرشیو انتشار"],["logs","گزارش فعالیت"],["export","پشتیبان"]]:[])];
  const page:any={minHeight:"100vh",background:"#10141d",color:"#f1f5f9",fontFamily:"Tahoma,sans-serif",padding:16,boxSizing:"border-box"};
  if(loading)return <main dir="rtl" style={page}>در حال بررسی ورود...</main>;
  if(!admin)return <main dir="rtl" style={{...page,display:"grid",placeItems:"center"}}><form onSubmit={login} style={{...panel,width:"min(100%,390px)",padding:25}}><h1>حواشی</h1><p style={{color:"#94a3b8"}}>ورود مدیران پنل</p><label>شناسه تلگرام</label><input style={{...input,margin:"8px 0 16px"}} value={telegramId} onChange={e=>setTelegramId(e.target.value)} inputMode="numeric" required/><label>کد شش‌رقمی</label><input style={{...input,margin:"8px 0 16px",letterSpacing:5,textAlign:"center"}} value={code} onChange={e=>setCode(e.target.value)} inputMode="numeric" maxLength={6} required/>{error&&<p style={{color:"#fca5a5"}}>{error}</p>}<button style={{...blue,width:"100%"}} disabled={busy}>{busy?"در حال ورود...":"ورود به پنل"}</button></form></main>;
  return <main dir="rtl" style={page}>
    <header style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap",borderBottom:"1px solid #293647",paddingBottom:14}}>
      <div><h1 style={{margin:0}}>حواشی</h1><small style={{color:"#94a3b8"}}>{owner?"مالک اصلی":"مدیر"} · دیتابیس {loaderData.dbConnected?"متصل":"قطع"}</small></div>
      <button style={red} onClick={logout}>خروج</button>
    </header>
    <nav style={{display:"flex",gap:7,flexWrap:"wrap",margin:"16px 0"}}>{nav.map(([key,title])=><button key={key} style={tab===key?blue:muted} onClick={()=>{setTab(key);setError("");setNotice("");}}>{title}</button>)}</nav>
    {error&&<div style={{...panel,color:"#fca5a5",marginBottom:12}}>{error}</div>}{notice&&<div style={{...panel,color:"#6ee7b7",marginBottom:12}}>{notice}</div>}
    {tab==="messages"&&<section>
      <div style={{...panel,display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(145px,1fr))",gap:10}}>
        <input style={input} placeholder="جست‌وجو در پیام و کاربر" value={query} onChange={e=>{setOffset(0);setQuery(e.target.value);}}/>
        <select style={input} value={status} onChange={e=>{setOffset(0);setStatus(e.target.value);}}><option value="">همه وضعیت‌ها</option>{["new","read","needs_review","archived"].map(x=><option key={x} value={x}>{label(x)}</option>)}</select>
        <label style={{fontSize:12}}>از تاریخ<input style={input} type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label>
        <label style={{fontSize:12}}>تا تاریخ<input style={input} type="date" value={to} onChange={e=>setTo(e.target.value)}/></label>
        <button style={muted} onClick={()=>loadMessages().catch(e=>setError(e.message))}>اعمال فیلتر / تازه‌سازی</button>
      </div>
      <p style={{color:"#94a3b8",fontSize:13}}>تعداد کل مطابق وضعیت انتخابی: {total.toLocaleString("fa-IR")}</p>
      <div style={{display:"grid",gap:12}}>{messages.map(m=><article key={m.id} style={panel}>
        <div style={{display:"flex",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}><strong>{[m.first_name,m.last_name].filter(Boolean).join(" ")||"کاربر بدون نام"} · #{m.id}</strong><span style={{color:"#93c5fd"}}>{label(m.status)} · {m.message_type}</span></div>
        <small style={{color:"#94a3b8",lineHeight:2}}>{m.telegram_id}{m.username?` · @${m.username}`:""} · {date(m.created_at)}</small>
        {(m.text_content||m.caption)&&<p style={{whiteSpace:"pre-wrap",lineHeight:2,background:"#101923",padding:12,borderRadius:8}}>{m.text_content||m.caption}</p>}
        {m.media?.map(x=><Media key={x.id} item={x}/> )}
        <div style={{display:"flex",gap:7,flexWrap:"wrap",marginTop:12}}>
          <button style={blue} onClick={()=>loadDetail(m.id).catch(e=>setError(e.message))}>جزئیات و گفتگو</button>
          <button style={muted} onClick={()=>changeStatus(m.id,"read")}>خوانده‌شده</button>
          <button style={muted} onClick={()=>changeStatus(m.id,"new")}>خوانده‌نشده</button>
          <button style={muted} onClick={()=>changeStatus(m.id,"archived")}>بایگانی</button>
          <button style={muted} onClick={()=>changeStatus(m.id,"needs_review")}>نیازمند بررسی</button>
        </div>
      </article>)}</div>
      <div style={{display:"flex",justifyContent:"space-between",marginTop:14}}><button style={muted} disabled={offset===0} onClick={()=>setOffset(Math.max(0,offset-30))}>قبلی</button><span style={{color:"#94a3b8"}}>{(offset+1).toLocaleString("fa-IR")} تا {(offset+messages.length).toLocaleString("fa-IR")}</span><button style={muted} disabled={offset+messages.length>=total} onClick={()=>setOffset(offset+30)}>بعدی</button></div>
    </section>}
    {tab==="users"&&<section style={{display:"grid",gap:12}}><div style={panel}><input style={input} placeholder="جست‌وجوی کاربر" value={userQuery} onChange={e=>setUserQuery(e.target.value)}/><button style={{...muted,marginTop:8}} onClick={()=>loadUsers().catch(e=>setError(e.message))}>جست‌وجو</button></div>{users.map(u=><div key={u.id} style={panel}><strong>{[u.first_name,u.last_name].filter(Boolean).join(" ")||"بدون نام"}</strong><p style={{color:"#94a3b8",fontSize:13}}>شناسه {u.telegram_id} · @{u.username||"—"} · {u.message_count} پیام · {u.is_blocked?"مسدود":"فعال"}</p><button style={blue} onClick={()=>action(async()=>{const d:any=await api(`/api/users/${u.id}`);setSelectedUser(d.user);setNotice(`تعداد پیام‌های این کاربر: ${d.messages.length}`);})}>نمایش کاربر</button> <button style={u.is_blocked?green:red} onClick={()=>blockUser(u.id,!u.is_blocked)}>{u.is_blocked?"رفع مسدودی":"مسدود کردن"}</button></div>)}{selectedUser&&<div style={panel}><h3>کاربر انتخاب‌شده</h3><pre style={{whiteSpace:"pre-wrap"}}>{JSON.stringify(selectedUser,null,2)}</pre></div>}</section>}
    {tab==="admins"&&owner&&<section style={{...panel}}><h3>افزودن مدیر</h3><div style={{display:"flex",gap:8,flexWrap:"wrap"}}><input style={{...input,flex:1,minWidth:180}} placeholder="شناسه تلگرام مدیر" value={newAdmin} onChange={e=>setNewAdmin(e.target.value)}/><button style={blue} onClick={addAdmin}>افزودن</button></div><h3>مدیران ثبت‌شده</h3>{admins.map(a=><div key={a.telegram_id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,borderTop:"1px solid #293647",padding:"12px 0"}}><span>{a.telegram_id} · {a.role==="owner"?"مالک":"مدیر"} · {a.is_active?"فعال":"غیرفعال"}</span>{a.role!=="owner"&&<button style={a.is_active?red:green} onClick={()=>toggleAdmin(a.telegram_id,!a.is_active)}>{a.is_active?"غیرفعال‌سازی":"فعال‌سازی"}</button>}</div>)}</section>}
    {tab==="publications"&&owner&&<section style={{display:"grid",gap:10}}>{publications.map(p=><div key={p.post_number} style={panel}><strong>شماره {p.post_number}</strong><p>{p.text_content||p.caption||"بدون متن"}</p><small style={{color:"#94a3b8"}}>پیام #{p.message_id} · {date(p.published_at)}</small></div>)}</section>}
    {tab==="logs"&&owner&&<section style={{display:"grid",gap:8}}>{logs.map(l=><div key={l.id} style={panel}><strong>{l.action}</strong><p style={{fontSize:13}}>{l.details}</p><small style={{color:"#94a3b8"}}>{l.admin_telegram_id} · {date(l.created_at)}</small></div>)}</section>}
    {tab==="export"&&owner&&<section style={panel}><h3>دریافت پشتیبان</h3><p style={{color:"#94a3b8",lineHeight:2}}>نسخه JSON شامل کاربران، پیام‌ها، رسانه‌ها، پاسخ‌ها، بررسی‌ها، مدیران، گزارش‌ها، شماره انتشار و وضعیت وب‌هوک است. اطلاعات نشست و هش کدهای ورود صادر نمی‌شود.</p><div style={{display:"flex",gap:8,flexWrap:"wrap"}}><a href="/api/export?format=json" style={{...blue,textDecoration:"none"}}>دانلود پشتیبان JSON</a><a href="/api/export?format=csv" style={{...muted,textDecoration:"none"}}>دانلود پیام‌ها CSV</a></div></section>}
    {detail&&<div onClick={()=>{setDetail(null);setDetailId(null);}} style={{position:"fixed",inset:0,background:"#000b",zIndex:5,display:"grid",placeItems:"center",padding:10}}>
      <section onClick={e=>e.stopPropagation()} style={{...panel,width:"min(900px,100%)",maxHeight:"94vh",overflowY:"auto",background:"#151e2a"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}><h2>گفتگو · پیام #{detail.message.id}</h2><button style={red} onClick={()=>{setDetail(null);setDetailId(null);}}>بستن</button></div>
        <p style={{color:"#94a3b8"}}>{detail.message.telegram_id} · {date(detail.message.created_at)}</p>
        <div style={{whiteSpace:"pre-wrap",lineHeight:2}}>{detail.message.text_content||detail.message.caption||"بدون متن"}</div>
        {detail.media.map(x=><Media key={x.id} item={x}/> )}
        <h3>تاریخچه پاسخ‌ها</h3>{detail.replies.map(r=><div key={r.id} style={{background:"#101923",padding:12,borderRadius:8,marginBottom:8}}><small style={{color:"#94a3b8"}}>مدیر {r.admin_telegram_id} · {date(r.created_at)}</small><p style={{whiteSpace:"pre-wrap"}}>{r.reply_text}</p>{r.media?.map(x=><Media key={x.id} item={x} reply/> )}</div>)}
        <h3>ارسال پاسخ خصوصی متنی</h3><textarea style={{...input,minHeight:90}} value={replyText} onChange={e=>setReplyText(e.target.value)} maxLength={4096} placeholder="متن پاسخ..."/><button style={{...blue,marginTop:8}} disabled={busy||!replyText.trim()} onClick={()=>sendText(detail.message.id)}>ارسال پاسخ</button>
        <h3>ارسال فایل خصوصی</h3><div style={{display:"grid",gap:8}}><select style={input} value={replyType} onChange={e=>setReplyType(e.target.value)}>{["photo","video","document","audio","voice"].map(x=><option key={x}>{x}</option>)}</select><input style={input} type="file" onChange={e=>setReplyFile(e.target.files?.[0]||null)}/><input style={input} placeholder="توضیح فایل (اختیاری)" value={replyCaption} onChange={e=>setReplyCaption(e.target.value)}/><button style={blue} disabled={busy||!replyFile} onClick={()=>sendFile(detail.message.id)}>ارسال رسانه</button></div>
        <h3>بررسی پیام</h3><textarea style={{...input,minHeight:65}} placeholder="یادداشت بررسی (اختیاری)" value={note} onChange={e=>setNote(e.target.value)}/><div style={{display:"flex",gap:7,flexWrap:"wrap",marginTop:8}}><button style={green} onClick={()=>review(detail.message.id,"approved")}>تأیید</button><button style={red} onClick={()=>review(detail.message.id,"rejected")}>رد</button><button style={muted} onClick={()=>review(detail.message.id,"needs_review")}>ارجاع برای بررسی</button></div>
        <h3>ثبت انتشار دستی</h3>{detail.publication?<p>شماره ثبت‌شده: {detail.publication.post_number}</p>:<button style={green} onClick={()=>register(detail.message.id)}>ثبت انتشار دستی و تخصیص شماره</button>}<p style={{fontSize:12,color:"#94a3b8"}}>این دکمه هیچ پیامی به کانال ارسال نمی‌کند؛ فقط ثبت آرشیوی انجام می‌دهد.</p>
        <h3>سوابق بررسی</h3>{detail.reviews.map((r:any)=><p key={r.id} style={{fontSize:13}}>{label(r.decision)} · {r.admin_telegram_id} · {r.note||"بدون یادداشت"} · {date(r.created_at)}</p>)}
      </section>
    </div>}
    <footer style={{borderTop:"1px solid #293647",marginTop:30,paddingTop:15,color:"#64748b",fontSize:12}}>حواشی · سامانه مدیریت مستقل</footer>
  </main>;
}
