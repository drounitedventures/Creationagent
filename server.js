// server.js
import express from "express";

const {
  TELEGRAM_TOKEN,
  OPENAI_API_KEY,
  MAKE_WEBHOOK_URL,
  WP_URL,
  WP_USER,
  WP_APP_PASSWORD,
  ALLOWED_CHAT_IDS = ""
} = process.env;

if (!TELEGRAM_TOKEN || !OPENAI_API_KEY) {
  console.error("Missing TELEGRAM_TOKEN or OPENAI_API_KEY");
  process.exit(1);
}

const TG = `https://api.telegram.org/bot${TELEGRAM_TOKEN}`;
const FILES = `https://api.telegram.org/file/bot${TELEGRAM_TOKEN}`;
const allow = new Set(ALLOWED_CHAT_IDS.split(",").map(s=>s.trim()).filter(Boolean));

const app = express();
app.use(express.json({ limit: "15mb" }));

async function tgSend(chat_id, text, opts={}) {
  return fetch(`${TG}/sendMessage`, {
    method:"POST",
    headers:{ "Content-Type":"application/json" },
    body: JSON.stringify({ chat_id, text, parse_mode:"Markdown", ...opts })
  });
}

async function getFileUrl(file_id){
  const meta = await fetch(`${TG}/getFile?file_id=${file_id}`).then(r=>r.json());
  if(!meta.ok) throw new Error("getFile failed");
  return `${FILES}/${meta.result.file_path}`;
}

async function chat(messages){
  const r = await fetch("https://api.openai.com/v1/chat/completions",{
    method:"POST",
    headers:{ "Authorization":`Bearer ${OPENAI_API_KEY}`, "Content-Type":"application/json"},
    body: JSON.stringify({ model:"gpt-5-thinking", temperature:0.2, messages })
  }).then(r=>r.json());
  return r;
}

async function transcribeOggUrl(url){
  const audio = await fetch(url).then(r=>r.arrayBuffer());
  const fd = new FormData();
  fd.append("file", new Blob([audio], {type:"audio/ogg"}), "voice.ogg");
  fd.append("model","whisper-1");
  const r = await fetch("https://api.openai.com/v1/audio/transcriptions",{
    method:"POST",
    headers:{ "Authorization":`Bearer ${OPENAI_API_KEY}`},
    body: fd
  }).then(r=>r.json());
  return r.text || "";
}

// Intent schema and router
const SYSTEM = {
  role:"system",
  content:`You are "Creation", an intent router. Return only compact JSON:
{"intent":"write_post|post_wordpress|trigger_make|make_doc|stripe_link|scrape_leads|call_prospect|pitch_product|fulfill_order|general_help",
 "params":{...},
 "confirmation":"short status"}`
};

async function route(text){
  const r = await chat([SYSTEM,{role:"user",content:text}]);
  const msg = r.choices?.[0]?.message?.content || "{}";
  try { return JSON.parse(msg); } catch { return { intent:"general_help", params:{ q:text } }; }
}

// Executors
const cache = new Map();

async function execIntent(chat_id, intent, params){
  switch(intent){

    case "write_post": {
      const topic = params.topic || "how to choose a standing desk";
      const res = await chat([
        {role:"system",content:"Write a 1200-1600 word SEO post. H2/H3, bullets, FAQ, neutral tone."},
        {role:"user",content:`Topic: ${topic}\nAudience: ${params.audience||"buyers"}\nInclude internal/external link placeholders.`}
      ]);
      const article = res.choices?.[0]?.message?.content || "No output.";
      cache.set(chat_id, { article, title: params.title || topic });
      return tgSend(chat_id, "*Draft ready.* Say 'post this' to publish, or 'edit: ...' to modify.");
    }

    case "post_wordpress": {
      const stash = cache.get(chat_id);
      if(!stash) return tgSend(chat_id, "No draft in session. Say: 'write me a post about X' first.");
      if(!WP_URL || !WP_USER || !WP_APP_PASSWORD) return tgSend(chat_id, "WP env vars missing.");
      const token = Buffer.from(`${WP_USER}:${WP_APP_PASSWORD}`).toString("base64");
      const r = await fetch(`${WP_URL}/wp-json/wp/v2/posts`,{
        method:"POST",
        headers:{ "Authorization":`Basic ${token}`, "Content-Type":"application/json"},
        body: JSON.stringify({ title: stash.title, content: stash.article, status: params.status||"draft" })
      }).then(r=>r.json());
      return tgSend(chat_id, `Posted. Post ID: ${r.id || "unknown"}.`);
    }

    case "stripe_link": {
      if(!MAKE_WEBHOOK_URL) return tgSend(chat_id, "MAKE_WEBHOOK_URL not set.");
      const req = { event:"stripe_checkout", data:{ name: params.name||"Service", price: params.price||97, currency:"usd" } };
      const r = await fetch(MAKE_WEBHOOK_URL, {method:"POST", headers:{ "Content-Type":"application/json"}, body: JSON.stringify(req)}).then(r=>r.json()).catch(()=>null);
      return tgSend(chat_id, `Checkout: ${r?.url || "created in Make"}`);
    }

    case "scrape_leads": {
      if(!MAKE_WEBHOOK_URL) return tgSend(chat_id, "MAKE_WEBHOOK_URL not set.");
      const req = { event:"scrape_leads", data:{ query: params.query||"", sources: params.sources||[] } };
      await fetch(MAKE_WEBHOOK_URL, {method:"POST", headers:{ "Content-Type":"application/json"}, body: JSON.stringify(req)});
      return tgSend(chat_id, "Lead scrape started.");
    }

    case "call_prospect": {
      if(!MAKE_WEBHOOK_URL) return tgSend(chat_id, "MAKE_WEBHOOK_URL not set.");
      const req = { event:"call_prospect", data:{ phone: params.phone, script: params.script||"", transfer_to: params.transfer_to||"" } };
      await fetch(MAKE_WEBHOOK_URL, {method:"POST", headers:{ "Content-Type":"application/json"}, body: JSON.stringify(req)});
      return tgSend(chat_id, "Outbound call queued.");
    }

    case "pitch_product": {
      const brief = params.brief || "30-second pitch for a content package at $297/mo. Focus ROI, speed, zero hassle.";
      const res = await chat([
        {role:"system",content:"Write a concise sales pitch. 120 words. Clear CTA. No fluff."},
        {role:"user",content: brief}
      ]);
      const pitch = res.choices?.[0]?.message?.content || "No pitch.";
      cache.set(chat_id, { pitch });
      if(params.auto_call && params.phone){
        const req = { event:"call_prospect", data:{ phone: params.phone, script: pitch } };
        if(MAKE_WEBHOOK_URL) await fetch(MAKE_WEBHOOK_URL,{method:"POST",headers:{ "Content-Type":"application/json"},body: JSON.stringify(req)});
      }
      return tgSend(chat_id, `Pitch ready:\n\n${pitch}`);
    }

    case "fulfill_order": {
      if(!MAKE_WEBHOOK_URL) return tgSend(chat_id, "MAKE_WEBHOOK_URL not set.");
      const req = { event:"fulfill_order", data: params };
      await fetch(MAKE_WEBHOOK_URL, {method:"POST", headers:{ "Content-Type":"application/json"}, body: JSON.stringify(req)});
      return tgSend(chat_id, "Fulfillment triggered.");
    }

    default:
      return tgSend(chat_id, "Try:\n• “Scrape leads for medical spas in Sarasota with emails”\n• “Call +1xxx with this script ...”\n• “Pitch product: $297/mo social pack”\n• “Fulfill order #123 to john@domain.com”");
  }
}

// Telegram webhook
app.post("/webhook/telegram", async (req,res)=>{
  res.sendStatus(200);
  try{
    const update = req.body;
    const msg = update.message || update.edited_message;
    if(!msg) return;
    const chat_id = msg.chat.id;
    if(allow.size && !allow.has(String(chat_id))) return;

    let text = msg.text?.trim();

    if(!text && msg.voice?.file_id){
      const fileUrl = await getFileUrl(msg.voice.file_id);
      text = await transcribeOggUrl(fileUrl);
    }

    if(!text) return tgSend(chat_id, "Send text or a voice note.");
    if(text.toLowerCase().startsWith("edit:")){
      const stash = cache.get(chat_id);
      if(!stash?.article) return tgSend(chat_id, "No draft loaded.");
      const newBrief = text.slice(5).trim();
      const res2 = await chat([
        {role:"system",content:"You are an editor. Apply requested edits. Return full revised article only."},
        {role:"user",content:`Original:\n${stash.article}\n\nEdits:\n${newBrief}`}
      ]);
      stash.article = res2.choices?.[0]?.message?.content || stash.article;
      cache.set(chat_id, stash);
      return tgSend(chat_id, "Draft updated.");
    }
    if(text.toLowerCase()==="post this"){
      return execIntent(chat_id, "post_wordpress", { status:"publish" });
    }

    const routed = await route(text);
    await tgSend(chat_id, `• ${routed.intent} → ${routed.confirmation || "ok"}`);
    await execIntent(chat_id, routed.intent, routed.params||{});
  }catch(e){
    console.error(e);
  }
});

app.get("/", (_req,res)=>res.send("OK"));
app.listen(process.env.PORT||8080, ()=>console.log("up"));
