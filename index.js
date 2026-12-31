// asmr大肥鱼 · DSH 插件：监听助手最终回复 → 用 DSH 自己的对话模型（ctx.llm，新开一次独立请求，不占上下文）翻成日语 → 桌宠用 sasayaki 耳语念出
// 表情/小动作也由同一次翻译请求给出（{ja, emotion, action}），桌宠自动切换。
// 翻译优先走 DSH 宿主服务 ctx.llm（沿用本会话正在用的 provider/model 路由，从 request/header 事件捕获）；
// ctx.llm 不可用/失败时才回退到 OpenAI 兼容 HTTP 端点（本地 8080/8869 或配置的 API）。
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { makeTranslator, clampSpoken, parseResult, SYSTEM_PROMPT, cleanReplyText } from "./lib/translator.mjs";
import { ensurePet, pingPet, petSpeak, petStop, petHide, killSpawnedPet } from "./lib/pet-client.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PET_DIR = path.join(__dirname, "pet");

function dataDir() {
  const v = process.env.SASAPET_DSH_DATA;
  return v && !v.includes("${") ? v : path.join(os.homedir(), ".dsh", "sasayaki-pet-data");
}
const LOG_DIR = path.join(dataDir(), "logs");
const LOG_FILE = path.join(LOG_DIR, "plugin.log");
function log(...args) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")}\n`);
  } catch {}
}

/** 从 assistant/message 会话事件里取纯文本；带工具调用/非文本块的消息不算最终回复 */
function extractReply(event) {
  const data = event && event.data ? event.data : event;
  const msg = data && (data.message || data.assistantMessage || data);
  const content = msg && msg.content;
  if (typeof content === "string") return { text: content.trim(), final: true };
  if (!Array.isArray(content)) return { text: "", final: false };
  let text = "";
  let hasTool = false;
  for (const b of content) {
    if (!b || typeof b !== "object") continue;
    const t = String(b.type || "");
    if (/tool/i.test(t)) { hasTool = true; continue; }
    if (t === "text" || t === "output_text") { if (typeof b.text === "string") text += (text ? "\n" : "") + b.text; }
  }
  return { text: text.trim(), final: !hasTool };
}

/** 从 request/header 事件（或 session.requestHeader()）取本会话正在用的模型路由 {provider, model} */
function routeFromEvent(event) {
  const cfg = event && event.data && event.data.header && event.data.header.config;
  if (!cfg || !cfg.provider || !cfg.model) return null;
  return { provider: String(cfg.provider), model: String(cfg.model) };
}
function routeFromSession(session) {
  try {
    const h = session && typeof session.requestHeader === "function" ? session.requestHeader() : null;
    const cfg = h && h.config;
    if (cfg && cfg.provider && cfg.model) return { provider: String(cfg.provider), model: String(cfg.model) };
  } catch {}
  return null;
}

/** 用 DSH 自己的模型服务 ctx.llm 做一次独立翻译请求（不占主对话上下文）；返回 {ja,emotion,action} 或 null */
async function translateWithDshLlm(ctx, route, text, logFn = log) {
  try {
    const llm = ctx && ctx.llm;
    if (!llm || (typeof llm.stream !== "function" && typeof llm.prepareCall !== "function")) return null;
    if (!route || !route.provider || !route.model) return null;
    const prompt = `${SYSTEM_PROMPT}\n\n---\n以下是助手写给用户的回复原文（已去掉代码/路径，中文为主）。请按上面的要求只输出那个 JSON：\n${String(text).slice(0, 14000)}`;
    // 请求级用户输入：不带 id/source 的 user 消息即合法（RequestUserInput）
    const messages = [{ role: "user", content: [{ type: "text", text: prompt }] }];
    const ctl = new AbortController();
    const timer = setTimeout(() => { try { ctl.abort(new Error("translate timeout")); } catch {} }, 60000);
    try {
      let call = null;
      if (typeof llm.prepareCall === "function") {
        try {
          // 与 DSH 内置标题生成插件相同：prepareCall 取默认控制项，并把推理档选到该模型最低档（别思考太久）
          call = await llm.prepareCall({ provider: route.provider, model: route.model, maxTokens: 1400 }, ctl.signal, (controls, model) => {
            const eff = model && model.reasoning && Array.isArray(model.reasoning.efforts) && model.reasoning.efforts[0];
            return eff === undefined ? controls : { ...controls, reasoningEffort: eff.id };
          });
        } catch (e) { logFn("prepareCall failed", String((e && e.message) || e).slice(0, 200)); call = null; }
      }
      const base = call && call.config ? call.config : { provider: route.provider, model: route.model, maxTokens: 1400 };
      const options = { ...base, messages, signal: ctl.signal };
      const stream = call && typeof call.stream === "function" ? call.stream(options) : llm.stream(options);
      let out = "";
      for await (const chunk of stream) {
        if (!chunk || typeof chunk !== "object") continue;
        if (chunk.type === "text-delta" && typeof chunk.text === "string") out += chunk.text;
        else if (chunk.type === "finish") {
          const kind = chunk.reason && chunk.reason.kind;
          if (kind && kind !== "stop" && kind !== "max-tokens") {
            logFn("llm finish", kind, String(JSON.stringify((chunk.reason && chunk.reason.failure) || {})).slice(0, 200));
            if (kind === "error" || kind === "aborted") { out = ""; break; }
          }
        }
      }
      const parsed = out ? parseResult(out) : null;
      if (!parsed) logFn("llm empty result", { chars: out.length });
      return parsed;
    } finally {
      clearTimeout(timer);
      try { ctl.abort(); } catch {}
    }
  } catch (e) {
    logFn("llm translate error", String((e && e.message) || e).slice(0, 240));
    return null;
  }
}

export const name = "sasayaki-pet";
// cordis 要求先声明注入的服务才能通过 ctx.xxx 访问（否则取 ctx.llm 会抛 "cannot get property llm without inject"）
export const inject = ["llm"];

export function apply(ctx, config = {}) {
  const cfg = config && typeof config === "object" ? config : {};
  // DSH 这份桌宠用独立档案目录（%APPDATA%\sasayaki-pet-dsh），窗口位置/缩放/字幕/语速不与其它插件副本混用
  try { if (!process.env.SASAPET_PROFILE) process.env.SASAPET_PROFILE = "dsh"; } catch {}
  // 总开关 enabled=false：插件完全停用（不拉桌宠、不翻译不朗读）
  if (cfg.enabled === false) { log("plugin disabled (enabled=false); idle"); return; }
  const autoSpeak = cfg.autoSpeak !== false;
  const showPet = cfg.showPet !== false; // false = 关 Live2D 画面（隐藏窗口），语音照常
  const maxChars = Number(cfg.maxChars) || 0;
  const debounceMs = Number(cfg.debounceMs) >= 100 ? Number(cfg.debounceMs) : 1200;
  const useLlm = cfg.useLlm !== false; // 优先用 DSH 自己的模型（ctx.llm）
  const translator = makeTranslator(cfg.translator || {});
  const pendingBySession = new Map();
  const routeBySession = new Map(); // sid -> {provider, model}
  let lastRoute = null;
  let chain = Promise.resolve();
  let stats = { replies: 0, spoken: 0, skipped: 0, lastAt: 0 };
  let disposed = false;

  function rememberRoute(sid, route) {
    if (!route) return;
    routeBySession.set(sid, route);
    lastRoute = route;
  }

  function speakReply(text, sid) {
    if (disposed) return;
    chain = chain
      .then(async () => {
        const t0 = Date.now();
        const cleaned = cleanReplyText(text) || text;
        const route = (sid && routeBySession.get(sid)) || lastRoute;
        let r = null;
        let source = "";
        if (useLlm && route) {
          r = await translateWithDshLlm(ctx, route, cleaned);
          if (r && r.ja) source = "dsh-llm";
          else log("dsh llm translate unavailable/failed, fallback http", { route, chars: text.length });
        }
        if (!r || !r.ja) {
          r = await translator.translate(cleaned);
          if (r && r.ja) source = "http";
        }
        if (!r || !r.ja) { stats.skipped++; log("skip: translator unavailable", { chars: text.length, hadRoute: !!route }); return; }
        const ja = clampSpoken(r.ja, maxChars);
        try {
          await ensurePet(PET_DIR, { log });
          if (showPet === false) { try { await petHide(); } catch {} }
          await petSpeak({ text: ja, emotion: r.emotion || "", action: r.action || "", id: "dsh-" + Date.now() });
          stats.spoken++; stats.lastAt = Date.now();
          log("spoke", { jaChars: ja.length, emotion: r.emotion || "", action: r.action || "", ms: Date.now() - t0, source, model: route ? route.provider + "/" + route.model : "" });
        } catch (e) {
          stats.skipped++;
          log("speak failed", String((e && e.message) || e));
        }
      })
      .catch((e) => log("chain error", String((e && e.message) || e)));
  }

  function flush(sid) {
    const p = pendingBySession.get(sid);
    if (!p) return;
    clearTimeout(p.timer);
    pendingBySession.delete(sid);
    speakReply(p.text, sid);
  }

  function onSessionEvent(session, event) {
    if (disposed || !event || typeof event !== "object") return;
    const type = event.type;
    const sid = (session && session.id) || event.sessionId || "default";
    if (type === "request/header") {
      // 记录该会话这次请求用的模型路由（provider/model），翻译时沿用“正在用的模型”
      rememberRoute(sid, routeFromEvent(event) || routeFromSession(session));
      return;
    }
    if (type === "turn/end") { flush(sid); return; }
    if (type !== "assistant/message") return;
    // 顺手从会话对象补一次路由（有的版本事件里不带 route）
    const sr = routeFromSession(session);
    if (sr) rememberRoute(sid, sr);
    const { text, final } = extractReply(event);
    // 新的步骤开始/工具消息：取消上一段还没念的候选
    const prev = pendingBySession.get(sid);
    if (prev) { clearTimeout(prev.timer); pendingBySession.delete(sid); }
    if (!final || !text || text.length < 2) return;
    if (!autoSpeak) return;
    stats.replies++;
    const timer = setTimeout(() => flush(sid), debounceMs);
    try { if (timer.unref) timer.unref(); } catch {}
    pendingBySession.set(sid, { timer, text });
  }

  // cordis 事件：session/event(session, event)
  ctx.on("session/event", onSessionEvent);

  // 启动时拉起桌宠（已有实例则复用）
  ensurePet(PET_DIR, { log })
    .then(async (st) => { if (showPet === false) { try { await petHide(); } catch {} } log("plugin applied; pet ready", { ready: st && st.ready, translation: useLlm ? "dsh-llm(ctx.llm) -> fallback http" : "http", endpoints: translator.endpoints, maxChars, autoSpeak, showPet }); })
    .catch((e) => log("ensurePet failed", String((e && e.message) || e)));

  // 插件卸载 / DSH 退出时清理：停掉本插件拉起的桌宠（若桌宠是别的插件/自己启动的则不杀）
  const dispose = () => {
    disposed = true;
    for (const p of pendingBySession.values()) { try { clearTimeout(p.timer); } catch {} }
    pendingBySession.clear();
    try { if (killSpawnedPet()) log("disposed: killed pet spawned by this plugin"); } catch {}
  };
  if (ctx && typeof ctx.effect === "function") {
    try { ctx.effect(() => dispose); } catch {}
  }
  // 兜底：进程直接退出时也把自己拉起的桌宠带走
  try { process.once("exit", () => { try { killSpawnedPet(); } catch {} }); } catch {}
}

// 供调试/测试用的只读信息（DSH 不要求导出，这里方便本机自测）
export const __test__ = { extractReply, translateWithDshLlm, routeFromEvent };
