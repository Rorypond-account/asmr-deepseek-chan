// 后台翻译器：用 WorkBuddy 的 codebuddy CLI（对话模型）或 OpenAI 兼容端点把回复翻成日语，并给情绪/动作标签。
// 不占主对话上下文、不显示在聊天窗口。
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const DEFAULT_ENDPOINTS = ["http://127.0.0.1:8080/v1", "http://127.0.0.1:8869/v1"];
export const ACTIONS = ["none", "finger", "grass", "escape"];

export const SYSTEM_PROMPT = `你是「耳语配音导演」。用户会给你一段助手写给用户的回复（已经是去掉代码/路径/标记后的纯文本，中文为主）。
请把它改写成一段自然、口语化的日语，交给一个少女角色凑到用户耳边小声念出来。

要求：
1. 保留原意、结论和关键信息；语气贴近原文（温柔、调侃、认真、抱歉……），可以加一点口语语气词（ね、よ、だよ、……），但不要添加原文没有的事实。
2. 必须念得出来：不要 Markdown 标记；如果还有命令、文件路径、URL、英文代号，用一句简短日语概括（例如「コードも送ったよ」「リンクは画面にあるよ」），不要逐字念符号；数字保留；不要表情符号。
3. 如果原文是很长的列表或步骤，可以压缩成连贯的几句话，但不要漏掉用户需要知道的要点。
4. 输出一个 JSON 对象，只有三个字段：{"ja":"日语译文","emotion":"情绪标签","action":"动作标签"}，不要输出任何其他文字或代码块围栏。
5. emotion 只能是以下之一（按整段话最主要的情绪或最适合角色此刻的表情选一个）：
   neutral, happy, excited, love, shy, sad, cry, angry, nervous, confused, smug, embarrassed
6. action 是角色说话时顺手做的小动作，只能是以下之一：
   none（默认，大部分时候选这个，尤其是普通说明/汇报/技术内容）
   finger（竖食指：得意地提醒、调侃、说「だめだよ」「こうだよ」、强调某一点、小得意、教对方做事）
   grass（狗尾草：调皮地逗对方、撒娇、坏笑、说「ふふん」「ざんねんでした」、炫耀、捉弄）
   escape（慌张扑腾：被吓到、害羞到想逃、说「やばい」「にげたい」「もう無理」、心虚被抓包）
   只有在语气真的合适时才选非 none，宁可不选也不要乱配；同一条回复最多配一个动作。`;

/** 念之前先删掉不念的内容：代码块、行内代码、URL、Markdown 标记、表格符号…… → 缩短 CLI 输入/输出，显著降延迟 */
export function cleanReplyText(text) {
  const orig = String(text || "");
  if (!orig.trim()) return "";
  let s = orig.replace(/\r\n/g, "\n");
  s = s.replace(/```[\s\S]*?```/g, " "); // 代码块
  s = s.replace(/`[^`\n]*`/g, " "); // 行内代码 / 路径
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1"); // 图片→替代文字
  s = s.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1"); // 链接→文字
  s = s.replace(/https?:\/\/[^\s)）\]]+/g, " "); // 裸 URL
  s = s.replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/gm, " "); // 表格分隔行
  s = s.replace(/\|/g, " ");
  s = s.replace(/<\/?[a-zA-Z][^>]*>/g, " "); // HTML 标签
  s = s.replace(/\*\*|__/g, ""); // 粗体（要先于列表标记处理，否则 "**1. xx**" 这类去不掉）
  s = s.replace(/(^|\s)\*([^*\n]+)\*/g, "$1$2"); // 斜体
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, ""); // 标题 #
  s = s.replace(/^\s{0,3}>\s?/gm, ""); // 引用 >
  s = s.replace(/^\s{0,3}[-*+]\s+/gm, ""); // 无序列表
  s = s.replace(/^\s{0,3}\d+[.)、]\s*/gm, ""); // 有序列表编号（"1. " / "1)" / "1、" 无空格也可）
  s = s.replace(/^\s*---+\s*$/gm, " "); // 分割线
  s = s.replace(/[ \t]+/g, " ");
  const lines = s.split("\n").map((l) => l.trim()).filter(Boolean);
  let out = "";
  for (const l of lines) {
    if (!out) out = l;
    else if (/[。！？!?…：:、，,」』）)]$/.test(out)) out += l;
    else out += "。" + l;
  }
  out = out.replace(/\s+/g, " ").trim();
  // 清完几乎没内容（比如整条都是代码/路径）就退回原文，让提示词去概括
  if (out.length < 8 && orig.trim().length >= 20) return orig.trim();
  return out;
}

function stripThink(s) {
  return String(s || "").replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/^[\s\S]*?\n<\/think>/i, "").trim();
}

export function parseResult(content) {
  let s = stripThink(content).trim();
  s = s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  if (a >= 0 && b > a) {
    try {
      const o = JSON.parse(s.slice(a, b + 1));
      const ja = typeof o.ja === "string" ? o.ja.trim() : "";
      const emotion = typeof o.emotion === "string" ? o.emotion.trim().toLowerCase() : "";
      const action = typeof o.action === "string" ? o.action.trim().toLowerCase() : "";
      if (ja) return { ja, emotion, action: ACTIONS.includes(action) ? action : "" };
    } catch {}
  }
  // 容错：模型没按 JSON 输出 → 把整段当译文，情绪留空（由桌宠本地启发式判断）
  if (s) return { ja: s, emotion: "", action: "" };
  return null;
}

async function fetchJson(url, options, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: ctl.signal });
    const text = await res.text();
    if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 160)}`);
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

export function makeTranslator(settings = {}) {
  const endpoints = Array.isArray(settings.endpoints) && settings.endpoints.length ? settings.endpoints.map((u) => String(u).replace(/\/+$/, "")) : DEFAULT_ENDPOINTS;
  const forcedModel = settings.model || "";
  const apiKey = settings.apiKey || settings.api_key || "";
  const timeoutMs = Number(settings.timeoutMs) > 1000 ? Number(settings.timeoutMs) : 60000;
  let cache = null; // { base, model, at }

  async function discover(force = false) {
    if (!force && cache && Date.now() - cache.at < 20000) return cache;
    for (const base of endpoints) {
      try {
        const headers = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
        const j = await fetchJson(`${base}/models`, { headers }, 2500);
        const list = Array.isArray(j?.data) ? j.data : Array.isArray(j) ? j : [];
        const ids = list.map((m) => m && (m.id || m.name || m.model)).filter(Boolean);
        let model = forcedModel || ids[0] || "";
        if (!model) continue;
        if (forcedModel && ids.length && !ids.includes(forcedModel)) model = forcedModel; // 允许服务端别名，交给服务端判断
        cache = { base, model, at: Date.now() };
        return cache;
      } catch {
        // 该端点不可用，试下一个
      }
    }
    return null;
  }

  /** 翻成日语；返回 {ja, emotion} 或 null（端点不可用/失败） */
  async function translate(text, { systemPrompt } = {}) {
    const input = String(text || "").trim();
    if (!input) return null;
    const t = await discover();
    if (!t) return null;
    const payload = {
      model: t.model,
      messages: [
        { role: "system", content: systemPrompt || SYSTEM_PROMPT },
        { role: "user", content: input.slice(0, 14000) },
      ],
      temperature: 0.25,
      max_tokens: 4096,
      stream: false,
    };
    const headers = { "Content-Type": "application/json", ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) };
    try {
      const j = await fetchJson(`${t.base}/chat/completions`, { method: "POST", headers, body: JSON.stringify(payload) }, timeoutMs);
      const content = j?.choices?.[0]?.message?.content;
      const out = parseResult(typeof content === "string" ? content : Array.isArray(content) ? content.map((c) => c?.text || "").join("") : "");
      if (!out) return null;
      cache.at = Date.now();
      return out;
    } catch (e) {
      cache = null;
      return null;
    }
  }

  async function probe() {
    const t = await discover(true);
    return t ? { ok: true, base: t.base, model: t.model } : { ok: false, endpoints };
  }

  return { translate, probe, endpoints };
}

/** 找可用的 codebuddy CLI（优先全局 npm 完整版，其次 WorkBuddy 自带 headless 版） */
export function findWorkBuddyCli() {
  const cands = [];
  const home = process.env.USERPROFILE || process.env.HOME || "";
  const globalBin = path.join(home, "AppData", "Roaming", "npm", "node_modules", "@tencent-ai", "codebuddy-code", "bin", "codebuddy");
  if (home && fs.existsSync(globalBin)) cands.push({ v: "global-npm", p: globalBin });
  const roots = ["C:/Program Files/WorkBuddy/versions", "C:/Program Files (x86)/WorkBuddy/versions", path.join(process.env.LOCALAPPDATA || "", "Programs/WorkBuddy/versions")];
  for (const base of roots) {
    try {
      for (const v of fs.readdirSync(base)) {
        const cliRoot = path.join(base, v, "resources", "app.asar.unpacked", "cli");
        const lite = path.join(cliRoot, "dist", "codebuddy-lite-wb.mjs");
        const bin = path.join(cliRoot, "bin", "codebuddy");
        if (fs.existsSync(lite)) cands.push({ v, p: lite });
        else if (fs.existsSync(bin)) cands.push({ v, p: bin });
      }
    } catch {}
  }
  cands.sort((a, b) => String(b.v).localeCompare(String(a.v), undefined, { numeric: true }));
  return cands.length ? cands[0].p : null;
}

function cliEnv() {
  // 继承 WorkBuddy 的环境（CLI 靠 WORKBUDDY_USER_DATA_DIR 等变量找登录态），只去掉会坏事的那几个
  const env = { ...process.env };
  for (const k of ["ELECTRON_RUN_AS_NODE", "NODE_OPTIONS", "CODEBUDDY_FORCE_HEADLESS_BUNDLE", "CODEBUDDY_FORCE_LITE_WB_BUNDLE", "HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy", "ALL_PROXY", "all_proxy"]) delete env[k];
  return env;
}

function parseCliOutput(stdout) {
  const s = String(stdout || "").trim();
  if (!s) return "";
  // --output-format json 实际返回的是一个 JSON 数组（消息/结果事件列表），result 文本可能在最后一个对象的 result 字段，或 assistant.message.content[].text 里
  const textOf = (o) => {
    if (!o || typeof o !== "object") return "";
    if (typeof o.result === "string" && o.result.trim()) return o.result;
    if (typeof o.content === "string" && o.content.trim()) return o.content;
    if (Array.isArray(o.content)) { const t = o.content.map((c) => (typeof c === "string" ? c : (c && (c.text || "")) || "")).join(""); if (t.trim()) return t; }
    if (o.message) { const t = textOf(o.message); if (t) return t; }
    return "";
  };
  const deep = (node, depth = 0) => {
    if (depth > 6 || node === null || node === undefined) return "";
    if (Array.isArray(node)) { for (let i = node.length - 1; i >= 0; i--) { const t = deep(node[i], depth + 1); if (t) return t; } return ""; }
    if (typeof node === "string") return "";
    if (typeof node === "object") { const t = textOf(node); if (t) return t; }
    return "";
  };
  try { const t = deep(JSON.parse(s)); if (t) return t; } catch {}
  for (const line of s.split(/\r?\n/).reverse()) {
    const l = line.trim();
    if (!l.startsWith("{") && !l.startsWith("[")) continue;
    try { const t = deep(JSON.parse(l)); if (t) return t; } catch {}
  }
  const a = s.indexOf("["), b = s.lastIndexOf("]");
  if (a >= 0 && b > a) { try { const t = deep(JSON.parse(s.slice(a, b + 1))); if (t) return t; } catch {} }
  return "";
}

/* ----------------------------- 一次性 CLI 调用（冷启动一份新进程，无状态） ----------------------------- */
async function translateViaCliOneShot(cli, prompt, { timeoutMs = 100000, workDir, log = () => {}, effort = "minimal", model = "" } = {}) {
  const args = [cli, "-p", prompt, "--output-format", "json", "--tools", ""];
  // 翻译不需要思考：把推理档位压到最低（关掉“思考”）
  if (effort) args.push("--effort", String(effort));
  if (model) args.push("--model", String(model));
  let wd = workDir || process.cwd();
  try { fs.mkdirSync(wd, { recursive: true }); } catch {}
  return await new Promise((resolve) => {
    let out = "", err = "", settled = false;
    const finish = (v) => { if (settled) return; settled = true; clearTimeout(timer); resolve(v); };
    let child;
    try {
      child = spawn(process.execPath, args, { cwd: wd, env: cliEnv(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (e) { log("cli spawn failed", String((e && e.message) || e)); resolve(null); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch {} log("cli timeout", timeoutMs); finish(null); }, timeoutMs);
    child.stdout.on("data", (d) => { out += d.toString("utf8"); if (out.length > 2_000_000) out = out.slice(-1_000_000); });
    child.stderr.on("data", (d) => { err += d.toString("utf8"); if (err.length > 8000) err = err.slice(-4000); });
    child.on("error", (e) => { log("cli error", String((e && e.message) || e)); finish(null); });
    child.on("close", (code) => {
      const raw = parseCliOutput(out);
      const parsed = raw ? parseResult(raw) : null;
      if (!parsed) { log("cli empty/failed", { code, exe: process.execPath, stdout: out.slice(-300), stderr: err.slice(-800) }); finish(null); return; }
      finish({ ...parsed, cli });
    });
  });
}

/* ----------------------------- 常驻 CLI 会话（stream-json 输入/输出，省掉每次 2~3s 冷启动） ----------------------------- */
// 协议（codebuddy CLI，Claude Code 同款）：stdin 每行一条 {"type":"user","message":{"role":"user","content":"..."}}；
// stdout 是 NDJSON 事件流，一轮结束会有一条 {"type":"result","result":"...","is_error":false}。进程保持等待下一条 stdin。
let cliSession = null;
const SESSION_MAX_TURNS = 12; // 复用到 12 轮就换新进程，避免同一会话历史越积越长拖慢首字
const SESSION_MAX_AGE_MS = 20 * 60 * 1000;

function closeCliSession(reason, log) {
  const s = cliSession;
  cliSession = null;
  if (!s) return;
  try { if (s.pending) { const p = s.pending; s.pending = null; try { clearTimeout(p.timer); } catch {} p.resolve(null); } } catch {}
  try { s.child.kill(); } catch {}
  if (reason && log) { try { log("cli session closed", reason); } catch {} }
}

function ensureCliSession(cli, { effort, model, workDir, log }) {
  const now = Date.now();
  if (cliSession) {
    const stale = cliSession.replies >= SESSION_MAX_TURNS || now - cliSession.startedAt > SESSION_MAX_AGE_MS || cliSession.cli !== cli || cliSession.effort !== effort || cliSession.model !== model || cliSession.child.exitCode !== null;
    if (!stale) return cliSession;
    closeCliSession("recycle", log);
  }
  let wd = workDir || process.cwd();
  try { fs.mkdirSync(wd, { recursive: true }); } catch {}
  const args = [cli, "--print", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--tools", ""];
  if (effort) args.push("--effort", String(effort));
  if (model) args.push("--model", String(model));
  let child;
  try {
    child = spawn(process.execPath, args, { cwd: wd, env: cliEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  } catch (e) { log("cli session spawn failed", String((e && e.message) || e)); return null; }
  const sess = { child, lineBuf: "", pending: null, stderr: "", replies: 0, startedAt: now, cli, effort, model, workDir: wd };
  cliSession = sess;
  child.stdout.on("data", (d) => {
    sess.lineBuf += d.toString("utf8");
    if (sess.lineBuf.length > 2_000_000) sess.lineBuf = sess.lineBuf.slice(-1_000_000);
    let i;
    while ((i = sess.lineBuf.indexOf("\n")) >= 0) {
      const line = sess.lineBuf.slice(0, i).trim();
      sess.lineBuf = sess.lineBuf.slice(i + 1);
      if (!line || line[0] !== "{") continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (ev.type === "result" && sess.pending) {
        const p = sess.pending;
        sess.pending = null;
        try { clearTimeout(p.timer); } catch {}
        sess.replies++;
        if (ev.is_error) { try { p.log("cli session result error", String(ev.result || "").slice(0, 200)); } catch {} p.resolve(null); continue; }
        const raw = typeof ev.result === "string" && ev.result.trim() ? ev.result : "";
        const parsed = raw ? parseResult(raw) : null;
        if (!parsed) { try { p.log("cli session empty result", raw.slice(0, 160)); } catch {} p.resolve(null); continue; }
        p.resolve({ ...parsed, cli: sess.cli });
        // 这一轮用完刚好到回收上限：立刻换新进程并预热下一个，别让下一条回复又吃冷启动
        if (sess.replies >= SESSION_MAX_TURNS) {
          const opt = { workDir: sess.workDir, log, effort: sess.effort, model: sess.model };
          setTimeout(() => { try { warmCliSession(opt).catch(() => {}); } catch {} }, 50);
        }
      }
    }
  });
  child.stderr.on("data", (d) => { sess.stderr += d.toString("utf8"); if (sess.stderr.length > 8000) sess.stderr = sess.stderr.slice(-4000); });
  child.on("error", (e) => { log("cli session error", String((e && e.message) || e)); if (cliSession === sess) closeCliSession("", null); });
  child.on("close", (code) => {
    if (cliSession === sess) cliSession = null;
    if (sess.pending) {
      const p = sess.pending;
      sess.pending = null;
      try { clearTimeout(p.timer); } catch {}
      log("cli session closed mid-request", { code, stderr: sess.stderr.slice(-300) });
      p.resolve(null);
    }
  });
  log("cli session started", { pid: child.pid, model, effort });
  return sess;
}

async function translateViaCliPersistent(prompt, { timeoutMs, workDir, log, effort, model, cli }) {
  const sess = ensureCliSession(cli, { effort, model, workDir, log });
  if (!sess) return null;
  if (sess.pending) { log("cli session busy, fallback one-shot"); return null; }
  return await new Promise((resolve) => {
    const p = { resolve, timer: null, log };
    sess.pending = p;
    p.timer = setTimeout(() => {
      if (sess.pending === p) sess.pending = null;
      log("cli session timeout", timeoutMs);
      if (cliSession === sess) closeCliSession("timeout", log);
      else { try { sess.child.kill(); } catch {} }
      resolve(null);
    }, timeoutMs);
    try {
      sess.child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: prompt } }) + "\n");
    } catch (e) {
      log("cli session write failed", String((e && e.message) || e));
      if (sess.pending === p) sess.pending = null;
      try { clearTimeout(p.timer); } catch {}
      if (cliSession === sess) closeCliSession("write failed", log);
      resolve(null);
    }
  });
}

/**
 * 预热：启动时（以及常驻会话回收时）先起好常驻 CLI 会话并让它跑一轮极短的请求，
 * 把 node 启动 / 登录态读取 / 模型连接都提前热好，第一条真实回复就不用等十几秒冷启动。
 * 失败/超时静默忽略（只是预热）。
 */
export async function warmCliSession({ timeoutMs = 90000, workDir, log = () => {}, effort = "minimal", model = "", cli: cliOverride = "" } = {}) {
  const cli = cliOverride || findWorkBuddyCli();
  if (!cli) return false;
  const prompt = `热身：请只输出这一行 JSON，不要别的：{"ja":"ok","emotion":"neutral","action":"none"}`;
  try {
    const r = await translateViaCliPersistent(prompt, { timeoutMs, workDir, log, effort, model, cli });
    if (r) { try { log("cli session warmed", { model, effort }); } catch {} }
    return !!r;
  } catch (e) {
    try { log("cli warm error", String((e && e.message) || e)); } catch {}
    return false;
  }
}

/**
 * 用 codebuddy CLI 让对话模型把回复翻成日语。返回 {ja,emotion,action} 或 null。
 * persistent=true 时优先复用常驻 stream-json 会话（快 2~3s）；失败自动回退到一次性进程，功能不受影响。
 */
export async function translateViaCli(text, { timeoutMs = 100000, workDir, log = () => {}, effort = "minimal", model = "", persistent = false, cli: cliOverride = "" } = {}) {
  const cli = cliOverride || findWorkBuddyCli();
  if (!cli) { log("cli not found"); return null; }
  const prompt = `${SYSTEM_PROMPT}\n\n---\n以下是助手写给用户的回复原文（已去掉代码/路径，中文为主）。请按上面的要求只输出那个 JSON：\n${String(text).slice(0, 14000)}`;
  if (persistent) {
    try {
      const r = await translateViaCliPersistent(prompt, { timeoutMs, workDir, log, effort, model, cli });
      if (r) return r;
    } catch (e) { log("cli persistent error", String((e && e.message) || e)); }
    log("cli persistent unavailable, fallback one-shot");
  }
  return await translateViaCliOneShot(cli, prompt, { timeoutMs, workDir, log, effort, model });
}

/** 截断：maxChars>0 时按字符数截取（尽量落在句末标点/自然位置），否则全文 */
export function clampSpoken(ja, maxChars) {
  const limit = Number(maxChars) || 0;
  if (!ja) return ja;
  if (limit <= 0 || ja.length <= limit) return ja;
  let cut = ja.slice(0, limit);
  const m = cut.match(/^[\s\S]*[。！？!?…、，,]/);
  if (m && m[0].length >= limit * 0.6) cut = m[0];
  return cut;
}
