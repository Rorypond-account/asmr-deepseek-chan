// ささやき桌宠 —— Electron 主进程：透明置顶窗 + 本地静态/控制服务（HTTP + WebSocket，127.0.0.1:8790）
const { app, BrowserWindow, ipcMain, screen, Menu, globalShortcut } = require("electron");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { WebSocketServer } = require("ws");
const { spawn } = require("node:child_process");

const PORT = Number(process.env.SASAPET_PORT || 8790);
const ROOT = __dirname;
const MIN_W = 240;
const MIN_H = 300;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".tsv": "text/tab-separated-values; charset=utf-8",
  ".gguf": "application/octet-stream",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

let win = null;
let state = { x: null, y: null, w: 380, h: 580, opacity: 1, muted: false, hidden: false };
let pageState = { ready: false, speaking: false, text: "", emotion: "", speed: 0.95 };
let currentAction = "";
let clickThrough = false;
const clampOpacity = (v) => Math.max(0.1, Math.min(1, Number(v) || 1));
const CLICK_THROUGH_HOTKEYS = ["CommandOrControl+Alt+P", "CommandOrControl+Alt+Shift+P", "CommandOrControl+Alt+O", "CommandOrControl+Shift+F9"];
let clickThroughHotkey = "";
const SHOW_HOTKEYS = ["CommandOrControl+Alt+H", "CommandOrControl+Alt+Shift+H", "CommandOrControl+Alt+J", "CommandOrControl+Shift+F10"];
const MUTE_HOTKEYS = ["CommandOrControl+Alt+M", "CommandOrControl+Alt+Shift+M", "CommandOrControl+Alt+K", "CommandOrControl+Alt+F10"];
let showHotkey = "";
let muteHotkey = "";

/** 语音开关（静音）：true = 不说话（当前朗读立刻停、之后的 speak 直接丢弃） */
function setMuted(muted) {
  state.muted = !!muted;
  if (!state.muted) { /* noop */ }
  saveState();
  sendPage({ type: "mute", muted: !!state.muted });
  log("muted", !!state.muted);
  return !!state.muted;
}
/** 画面开关（Live2D 显示）：true = 隐藏窗口（语音不受影响；speak 不会再把它弹出来） */
function setHidden(hidden) {
  state.hidden = !!hidden;
  saveState();
  if (win && !win.isDestroyed()) {
    try {
      if (state.hidden) win.hide();
      else { win.showInactive(); win.setAlwaysOnTop(true, "floating"); }
    } catch {}
  }
  sendPage({ type: "visibility", hidden: !!state.hidden });
  log("hidden", !!state.hidden, "muted", !!state.muted);
  return !!state.hidden;
}
/** 全部关闭：关画面 + 关语音 */
function setAllOff() { setMuted(true); setHidden(true); return { muted: !!state.muted, hidden: !!state.hidden }; }

/** 鼠标穿透：开=点击直接穿到下面的窗口（不再挡住/点到桌宠）；关=可点击。全局热键 Ctrl+Alt+P 随时切回。 */
function setClickThrough(enabled) {
  enabled = !!enabled;
  clickThrough = enabled;
  if (win && !win.isDestroyed()) {
    try { win.setIgnoreMouseEvents(enabled, { forward: true }); } catch { try { win.setIgnoreMouseEvents(enabled); } catch {} }
  }
  sendPage({ type: "clickthrough", enabled });
  log("clickthrough", enabled);
  return clickThrough;
}
let pending = [];
let pageSocket = null;
let op = null;
let opTimer = null;

const stateFile = () => path.join(app.getPath("userData"), "state.json");
const logFile = () => path.join(app.getPath("userData"), "pet.log");
function log(...args) {
  try {
    fs.mkdirSync(path.dirname(logFile()), { recursive: true });
    fs.appendFileSync(logFile(), `[${new Date().toISOString()}] ${args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")}\n`);
  } catch {}
}
function loadState() {
  try { Object.assign(state, JSON.parse(fs.readFileSync(stateFile(), "utf8"))); } catch {}
}
function saveState() {
  try { fs.mkdirSync(path.dirname(stateFile()), { recursive: true }); fs.writeFileSync(stateFile(), JSON.stringify(state)); } catch {}
}

/* ----------------------------- 窗口拖动 / 改大小（主进程轮询光标） ----------------------------- */
function stopOp() {
  if (opTimer) { clearInterval(opTimer); opTimer = null; }
  if (op && win && !win.isDestroyed()) {
    const b = win.getBounds();
    Object.assign(state, { x: b.x, y: b.y, w: b.width, h: b.height });
    saveState();
  }
  op = null;
}
function startOp(kind, dir) {
  if (!win || win.isDestroyed()) return;
  stopOp();
  op = { kind, dir: dir || "", cx: 0, cy: 0, b: win.getBounds() };
  const p = screen.getCursorScreenPoint();
  op.cx = p.x; op.cy = p.y;
  opTimer = setInterval(() => {
    if (!op || !win || win.isDestroyed()) return;
    const c = screen.getCursorScreenPoint();
    const dx = c.x - op.cx, dy = c.y - op.cy;
    let { x, y, width: w, height: h } = op.b;
    if (op.kind === "move") {
      win.setBounds({ x: Math.round(x + dx), y: Math.round(y + dy), width: w, height: h });
      return;
    }
    const d = op.dir;
    if (d.includes("e")) w = Math.max(MIN_W, w + dx);
    if (d.includes("s")) h = Math.max(MIN_H, h + dy);
    if (d.includes("w")) { const nx = Math.min(x + dx, x + w - MIN_W); w = w + (x - nx); x = nx; }
    if (d.includes("n")) { const ny = Math.min(y + dy, y + h - MIN_H); h = h + (y - ny); y = ny; }
    win.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) });
  }, 16);
}

/* ----------------------------- 广播到页面 ----------------------------- */
function sendPage(msg) {
  const payload = JSON.stringify(msg);
  if (pageSocket && pageSocket.readyState === 1) {
    pageSocket.send(payload);
  } else {
    // 页面还没连上：排队（只保留最近 10 条）
    pending.push(payload);
    if (pending.length > 10) pending.shift();
  }
}
function flushPending() {
  if (!pageSocket || pageSocket.readyState !== 1) return;
  for (const p of pending.splice(0)) pageSocket.send(p);
}

/* ----------------------------- 光标位置广播（给桌宠眼睛追踪鼠标用） ----------------------------- */
let pointerTimer = null;
function startPointerBroadcast() {
  if (pointerTimer) return;
  pointerTimer = setInterval(() => {
    try {
      if (!win || win.isDestroyed() || !win.isVisible() || !pageSocket || pageSocket.readyState !== 1) return;
      const p = screen.getCursorScreenPoint();
      const b = win.getBounds();
      const nx = Math.max(-1, Math.min(1, ((p.x - b.x) / Math.max(1, b.width)) * 2 - 1));
      const ny = Math.max(-1, Math.min(1, ((p.y - b.y) / Math.max(1, b.height)) * 2 - 1));
      pageSocket.send(JSON.stringify({ type: "pointer", nx, ny }));
    } catch {}
  }, 50);
}

/* ----------------------------- 全局桌面左键监听（点桌面任意处 → 她看向那边） ----------------------------- */
let mouseWatch = null;
let quitting = false;
function startClickWatch() {
  if (mouseWatch) return;
  try {
    const script = path.join(ROOT, "mousewatch.ps1");
    if (!fs.existsSync(script)) return;
    mouseWatch = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", script], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    let buf = "";
    mouseWatch.stdout.on("data", (d) => {
      buf += d.toString("utf8");
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        const mm = /^(-?\d+)\s+(-?\d+)$/.exec(line);
        if (mm) onGlobalClick(Number(mm[1]), Number(mm[2]));
      }
    });
    mouseWatch.on("exit", () => { mouseWatch = null; setTimeout(() => { if (!quitting) startClickWatch(); }, 3000); });
    mouseWatch.on("error", (e) => log("mousewatch error", String((e && e.message) || e)));
    log("mouse watch started");
  } catch (e) { log("mouse watch failed", String((e && e.message) || e)); }
}
function onGlobalClick(px, py) {
  try {
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    const pt = { x: px, y: py }; // PowerShell(非 DPI 感知) 的 GetCursorPos 已与 Electron 屏幕坐标(DIP)一致，不要再用 screenToDipPoint
    const b = win.getBounds();
    const nx = Math.max(-1.6, Math.min(1.6, ((pt.x - b.x) / Math.max(1, b.width)) * 2 - 1));
    const ny = Math.max(-1.6, Math.min(1.6, ((pt.y - b.y) / Math.max(1, b.height)) * 2 - 1));
    log("lookAt", +nx.toFixed(2), +ny.toFixed(2));
    sendPage({ type: "lookAt", nx, ny });
  } catch {}
}

/* ----------------------------- 窗口 ----------------------------- */
function createWindow() {
  const wa = screen.getPrimaryDisplay().workArea;
  if (state.w == null || state.x == null || state.x > wa.x + wa.width - 80 || state.x < wa.x - state.w + 80) {
    state.w = state.w || 380; state.h = state.h || 580;
    state.x = wa.x + wa.width - state.w - 24;
    state.y = wa.y + wa.height - state.h - 24;
  }
  win = new BrowserWindow({
    x: Math.round(state.x), y: Math.round(state.y), width: Math.round(state.w), height: Math.round(state.h),
    minWidth: MIN_W, minHeight: MIN_H,
    frame: false, transparent: true, backgroundColor: "#00000000",
    resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
    skipTaskbar: true, alwaysOnTop: true, hasShadow: false, show: false,
    webPreferences: {
      preload: path.join(ROOT, "preload.cjs"),
      contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
    },
  });
  try { win.setAlwaysOnTop(true, "floating"); } catch {}
  try { win.setOpacity(clampOpacity(state.opacity)); } catch (e) { log("setOpacity failed", String((e && e.message) || e)); }
  try { win.setVisibleOnAllWorkspaces(true); } catch {}
  win.loadURL(`http://127.0.0.1:${PORT}/pet.html`);
  win.once("ready-to-show", () => { try { if (!state.hidden) win.showInactive(); } catch { if (!state.hidden) win.show(); } });
  win.on("closed", () => { win = null; });
  win.webContents.on("render-process-gone", (_e, d) => log("renderer gone", d));
  win.webContents.on("console-message", (_e, level, message) => { if (level >= 2) log("console", level, message); });
}

/* ----------------------------- HTTP API + 静态文件 + WS ----------------------------- */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", (c) => { size += c.length; if (size > 2 * 1024 * 1024) { reject(new Error("too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); } catch (e) { reject(e); } });
    req.on("error", reject);
  });
}
const json = (res, code, obj) => { const s = JSON.stringify(obj); res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(s), "Access-Control-Allow-Origin": "*" }); res.end(s); };

function pickEmotion(e) {
  return typeof e === "string" && e.trim() ? e.trim().toLowerCase() : "";
}

async function handleApi(req, res, url) {
  const p = url.pathname;
  if (req.method === "GET" && p === "/api/ping") {
    return json(res, 200, {
      ok: true, app: "sasayaki-pet", version: "1.0.0", port: PORT,
      ready: !!pageState.ready, speaking: !!pageState.speaking, text: pageState.text || "",
      emotion: pageState.emotion || "", speed: pageState.speed, action: pageState.action || currentAction,
      clickThrough, opacity: clampOpacity(state.opacity), subtitles: pageState.subtitles !== false, clickThroughHotkey: clickThroughHotkey || "NONE",
      muted: !!state.muted, hidden: !!state.hidden, showHotkey: showHotkey || "NONE", muteHotkey: muteHotkey || "NONE",
      visible: win ? win.isVisible() : false, bounds: win ? win.getBounds() : null,
    });
  }
  if (req.method !== "POST") return json(res, 405, { ok: false, error: "method not allowed" });
  let body = {};
  try { body = await readBody(req); } catch (e) { return json(res, 400, { ok: false, error: "bad json" }); }

  if (p === "/api/speak") {
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text) return json(res, 400, { ok: false, error: "text required" });
    if (state.muted) { log("api speak skipped: muted", { chars: text.length }); return json(res, 200, { ok: true, accepted: false, muted: true }); }
    if (win && !win.isDestroyed() && !win.isVisible() && !state.hidden) win.showInactive();
    const msg = { type: "speak", text, emotion: pickEmotion(body.emotion), action: String(body.action || "").trim().toLowerCase(), speed: Number(body.speed) || undefined, id: body.id || String(Date.now()) };
    sendPage(msg);
    currentAction = msg.action || "";
    log("api speak", { chars: text.length, emotion: msg.emotion, action: msg.action, id: msg.id });
    return json(res, 200, { ok: true, accepted: true, id: msg.id });
  }
  if (p === "/api/stop") { sendPage({ type: "stop" }); return json(res, 200, { ok: true }); }
  if (p === "/api/emotion") { sendPage({ type: "emotion", emotion: pickEmotion(body.emotion) || "默认" }); return json(res, 200, { ok: true }); }
  if (p === "/api/speed") {
    const speed = Number(body.speed);
    if (!(speed >= 0.5 && speed <= 2)) return json(res, 400, { ok: false, error: "speed 0.5-2" });
    sendPage({ type: "speed", speed });
    return json(res, 200, { ok: true, speed });
  }
  if (p === "/api/opacity") {
    const v = clampOpacity(body.opacity);
    state.opacity = v;
    saveState();
    if (win && !win.isDestroyed()) { try { win.setOpacity(v); } catch (e) { log("setOpacity error", String((e && e.message) || e)); } }
    sendPage({ type: "opacity", opacity: v });
    log("opacity", v);
    return json(res, 200, { ok: true, opacity: v });
  }
  if (p === "/api/clickthrough") {
    const next = body.toggle ? !clickThrough : !!body.enabled;
    const now = setClickThrough(next);
    return json(res, 200, { ok: true, clickThrough: now, hotkey: clickThroughHotkey || "NONE" });
  }
  if (p === "/api/show") { setHidden(false); return json(res, 200, { ok: true, hidden: false, muted: !!state.muted }); }
  if (p === "/api/hide") { setHidden(true); return json(res, 200, { ok: true, hidden: true }); }
  if (p === "/api/mute") {
    const next = body.toggle ? !state.muted : body.muted === undefined ? true : !!body.muted;
    const now = setMuted(next);
    return json(res, 200, { ok: true, muted: now });
  }
  if (p === "/api/alloff") { const r = setAllOff(); return json(res, 200, { ok: true, ...r }); }
  if (p === "/api/quit") { json(res, 200, { ok: true }); setTimeout(() => app.quit(), 50); return; }
  return json(res, 404, { ok: false, error: "unknown api" });
}

function handleStatic(req, res, url) {
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { res.writeHead(400).end("bad path"); return; }
  if (rel === "/") rel = "/pet.html";
  const file = path.normalize(path.join(ROOT, rel));
  if (!file.startsWith(ROOT)) { res.writeHead(403).end("forbidden"); return; }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("404"); return; }
    const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": type, "Content-Length": st.size, "Cache-Control": "no-cache" });
    if (req.method === "HEAD") { res.end(); return; }
    fs.createReadStream(file).pipe(res);
  });
}

function startServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
      if (url.pathname.startsWith("/api/")) {
        handleApi(req, res, url).catch((e) => { try { json(res, 500, { ok: false, error: String(e && e.message || e) }); } catch {} });
      } else {
        handleStatic(req, res, url);
      }
    });
    const wss = new WebSocketServer({ server, path: "/ws", maxPayload: 8 * 1024 * 1024 });
    wss.on("connection", (ws) => {
      pageSocket = ws;
      ws.send(JSON.stringify({ type: "hello", state: pageState, clickThrough, hotkey: clickThroughHotkey || "NONE", opacity: clampOpacity(state.opacity), muted: !!state.muted, hidden: !!state.hidden, showHotkey: showHotkey || "NONE", muteHotkey: muteHotkey || "NONE" }));
      flushPending();
      ws.on("message", (raw) => {
        try {
          const m = JSON.parse(raw.toString("utf8"));
          if (m && m.type === "state") {
            pageState = { ...pageState, ...m, type: undefined };
            delete pageState.type;
          }
        } catch {}
      });
      ws.on("close", () => { if (pageSocket === ws) pageSocket = null; });
      ws.on("error", () => {});
    });
    server.on("error", (err) => reject(err));
    server.listen(PORT, "127.0.0.1", () => resolve(server));
  });
}

/* ----------------------------- 生命周期 ----------------------------- */
// 可选独立档案：SASAPET_PROFILE=dsh → 用户数据目录用 %APPDATA%\sasayaki-pet-dsh（窗口位置/大小/透明度/缩放/字幕/语速各自记忆）。
// 不设则共用默认 %APPDATA%\sasayaki-pet（WorkBuddy 插件用默认）。必须在 requestSingleInstanceLock 之前设置。
if (process.env.SASAPET_PROFILE) {
  try {
    const tag = String(process.env.SASAPET_PROFILE).replace(/[^a-zA-Z0-9_-]/g, "") || "alt";
    app.setPath("userData", path.join(app.getPath("appData"), "sasayaki-pet-" + tag));
  } catch {}
}
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
  app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
  app.whenReady().then(async () => {
    loadState();
    try {
      await startServer();
    } catch (e) {
      log("server start failed", String(e && e.message || e));
      app.quit();
      return;
    }
    createWindow();
    startClickWatch();

    ipcMain.on("win:drag-start", () => startOp("move", ""));
    ipcMain.on("win:resize-start", (_e, dir) => startOp("resize", String(dir || "")));
    ipcMain.on("win:op-end", () => stopOp());
    ipcMain.on("win:menu", () => {
      if (!win) return;
      const menu = Menu.buildFromTemplate([
        { label: "停止说话", click: () => sendPage({ type: "stop" }) },
        { label: (clickThrough ? "关闭鼠标穿透" : "鼠标穿透") + (clickThroughHotkey ? "（" + clickThroughHotkey.replace("CommandOrControl", "Ctrl") + "）" : ""), click: () => setClickThrough(!clickThrough) },
        { label: (state.muted ? "打开语音" : "关闭语音（静音）") + (muteHotkey ? "（" + muteHotkey.replace("CommandOrControl", "Ctrl") + "）" : ""), click: () => setMuted(!state.muted) },
        { label: (state.hidden ? "显示 Live2D（打开画面）" : "关闭 Live2D（隐藏画面）") + (showHotkey ? "（" + showHotkey.replace("CommandOrControl", "Ctrl") + "）" : ""), click: () => setHidden(!state.hidden) },
        { label: "全部关闭（画面 + 语音）" + (showHotkey ? "（" + showHotkey.replace("CommandOrControl", "Ctrl") + " 恢复画面）" : ""), click: () => setAllOff() },
        { type: "separator" },
        { label: "退出桌宠", click: () => app.quit() },
      ]);
      menu.popup({ window: win });
    });
    // 全局热键：鼠标穿透开/关（穿透时窗口点不到，靠它切回）。Ctrl+Alt+P 被别的软件占用时自动换下一个候选
    for (const hk of CLICK_THROUGH_HOTKEYS) {
      try { if (globalShortcut.register(hk, () => setClickThrough(!clickThrough))) { clickThroughHotkey = hk; break; } } catch (e) { log("hotkey register error", hk, String((e && e.message) || e)); }
    }
    for (const hk of SHOW_HOTKEYS) {
      try { if (globalShortcut.register(hk, () => setHidden(!state.hidden))) { showHotkey = hk; break; } } catch (e) { log("hotkey error", hk, String((e && e.message) || e)); }
    }
    for (const hk of MUTE_HOTKEYS) {
      try { if (globalShortcut.register(hk, () => setMuted(!state.muted))) { muteHotkey = hk; break; } } catch (e) { log("hotkey error", hk, String((e && e.message) || e)); }
    }
    log("hotkey registered", { clickThrough: clickThroughHotkey || "NONE", show: showHotkey || "NONE", mute: muteHotkey || "NONE" });
  });
  app.on("will-quit", () => { try { globalShortcut.unregisterAll(); } catch {} });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", () => { quitting = true; stopOp(); try { if (mouseWatch) mouseWatch.kill(); } catch {} });
  app.on("second-instance", () => { setHidden(false); });
}
