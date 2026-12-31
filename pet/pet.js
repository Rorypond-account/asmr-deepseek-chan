// ささやき桌宠 —— 页面逻辑：Live2D DeepSeek-chan + chibi-runtime(sasayaki) 耳语 + WebSocket 控制
// 只使用 sasayaki 耳语声音；语速可调；表情按台词情绪自动切换；左右耳交替。
import { load as loadTts } from "./vendor/chibi/js/tts.mjs";

const $ = (s) => document.querySelector(s);
const canvas = $("#live2d");
const subtitleEl = $("#subtitle");
const loadingEl = $("#loading");
const emoBadge = $("#emoBadge");
const speedEl = $("#speed");
const speedValEl = $("#speedVal");
const stopBtn = $("#stopBtn");
const dragBar = $("#dragBar");
const subToggleBtn = $("#subToggle");
const clickToggleBtn = $("#clickToggle");
const muteToggleBtn = $("#muteToggle");
const hideBtn = $("#hideToggle");
let muted = false;
let hiddenNow = false;
function applyMuteUi(v) {
  muted = !!v;
  if (muteToggleBtn) {
    muteToggleBtn.classList.toggle("on", !muted);
    muteToggleBtn.textContent = muted ? "语音关" : "语音";
    muteToggleBtn.title = muted ? "语音已关闭（点击打开）" : "语音开着（点击关闭：静音并停止朗读）";
  }
  if (muted) { try { stopPlayback("user"); } catch {} }
}
let hiddenRenderTimer = null;
let preserveViewOnce = false;
function destroyLive2D() {
  // 关画面时彻底销毁 PIXI / WebGL 上下文与模型贴图：显存与贴图内存才会真正释放（只停 ticker 不会掉）
  try {
    if (app) {
      try { const gl = app.renderer && app.renderer.gl; const ext = gl && gl.getExtension("WEBGL_lose_context"); if (ext) ext.loseContext(); } catch {}
      try { app.ticker.stop(); } catch {}
      try { app.destroy(true, { children: true, texture: true, baseTexture: true }); } catch {}
    }
  } catch {}
  app = null;
  model = null;
  fit = null;
  earRig = null;
  earRigWrapped = false;
  earAngleNow = 0;
}
function applyHiddenRender(h) {
  hiddenNow = !!h;
  try {
    if (hiddenNow) {
      if (!hiddenRenderTimer) hiddenRenderTimer = setInterval(() => { try { onTick(); } catch {} }, 33);
      destroyLive2D();
    } else {
      if (hiddenRenderTimer) { clearInterval(hiddenRenderTimer); hiddenRenderTimer = null; }
      if (!app) {
        preserveViewOnce = true;
        initLive2D()
          .then(() => { if (ready) loadingEl.classList.add("hidden"); })
          .catch((err) => console.error("Live2D reload failed:", err));
      } else {
        try { app.ticker.start(); } catch {}
      }
    }
  } catch {}
}
const opacityEl = $("#opacity");
const opacityValEl = $("#opacityVal");
function applyOpacityUi(v) {
  const n = Math.max(0.1, Math.min(1, Number(v) || 1));
  if (opacityEl) opacityEl.value = String(n);
  if (opacityValEl) opacityValEl.textContent = Math.round(n * 100) + "%";
}

const VOICE = "sasayaki";
const HOP_SEC = 1 / 60;
const EXPR_NAMES = ["默认", "脸红", "屑屑眼", "圈圈眼", "流泪", "流冷汗", "爱心眼", "黑脸", "兔牙", "＞＜"];

// 情绪 → 表情（支持英文键、中文键；其余值若是合法表情名也直接用）
const EMOTION_EXPR = {
  neutral: "默认", 默认: "默认", none: "默认",
  happy: "兔牙", 开心: "兔牙", 高兴: "兔牙", excited: "兔牙", 兴奋: "兔牙", 期待: "兔牙",
  love: "爱心眼", 爱: "爱心眼", 喜爱: "爱心眼", 心动: "爱心眼",
  shy: "脸红", 害羞: "脸红", 脸红: "脸红", embarrassed: "＞＜", 尴尬: "＞＜", 害羞脸红: "脸红",
  sad: "流泪", 难过: "流泪", 悲伤: "流泪", cry: "流泪", 哭: "流泪", 委屈: "流泪", lonely: "流泪",
  angry: "黑脸", 生气: "黑脸", 愤怒: "黑脸", annoyed: "黑脸", 不爽: "黑脸",
  nervous: "流冷汗", 紧张: "流冷汗", 害怕: "流冷汗", 担心: "流冷汗", anxious: "流冷汗", scared: "流冷汗",
  confused: "圈圈眼", 困惑: "圈圈眼", 疑惑: "圈圈眼", puzzled: "圈圈眼",
  smug: "屑屑眼", 得意: "屑屑眼", 调侃: "屑屑眼", teasing: "屑屑眼", playful: "屑屑眼", 坏笑: "屑屑眼",
};

const EMOTION_LABEL = {
  "默认": "", "兔牙": "开心", "爱心眼": "心动", "脸红": "害羞", "流泪": "难过",
  "黑脸": "生气", "流冷汗": "紧张", "圈圈眼": "困惑", "屑屑眼": "得意", "＞＜": "羞耻",
};

/* ------------------------------ 状态 ------------------------------ */
let ready = false;
let pendingAfterReady = null;
let speaker = null;
let audioCtx = null;
let master = null;
const pieces = [];
let segments = [];
let playing = false;
let currentIdx = -1;
let playEnd = 0;
let currentExpr = "默认";
let resetExprTimer = null;
let currentTurnId = null;

let speed = 0.95;
try {
  const saved = Number(localStorage.getItem("sasayaki.speed"));
  if (saved >= 0.7 && saved <= 1.3) speed = saved;
} catch {}

let subtitlesOn = true;
try { if (localStorage.getItem("sasayaki.subtitle") === "0") subtitlesOn = false; } catch {}
function applySubtitlePref() {
  $("#pet").classList.toggle("no-subtitle", !subtitlesOn);
  if (subToggleBtn) {
    subToggleBtn.classList.toggle("on", subtitlesOn);
    subToggleBtn.textContent = subtitlesOn ? "字幕" : "字幕关";
  }
  reportState();
}
let toastTimer = null;
function showToast(text, ms = 2600) {
  clearTimeout(toastTimer);
  if (playing) return;
  showSubtitle(text);
  toastTimer = setTimeout(() => { if (!playing) { subtitleEl.classList.remove("show"); reportState(); } }, ms);
}

/* ------------------------------ Live2D ------------------------------ */
let app = null;
let model = null;
let mouthCur = 0;
let mouthTarget = 0;
let fit = null;
let zoom = 1;
let panX = 0;
let panY = 0;
let savedView = null;
let viewRestored = false;
try {
  const v = JSON.parse(localStorage.getItem("sasayaki.view") || "null");
  if (v && typeof v === "object" && Number(v.zoom) >= 1) savedView = { zoom: Math.max(1, Math.min(5, Number(v.zoom) || 1)), panX: Number(v.panX) || 0, panY: Number(v.panY) || 0 };
} catch {}
function saveView() {
  try { localStorage.setItem("sasayaki.view", JSON.stringify({ zoom: +zoom.toFixed(3), panX: Math.round(panX), panY: Math.round(panY) })); } catch {}
}
let drag = null;
const ZOOM_MIN = 1;
const ZOOM_MAX = 5;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function clearBlackTriangle(pixels, width, height, u0, v0, u1, v1, u2, v2) {
  const ax = u0 * width, ay = v0 * height, bx = u1 * width, by = v1 * height, cx = u2 * width, cy = v2 * height;
  const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx))), maxX = Math.min(width - 1, Math.ceil(Math.max(ax, bx, cx)));
  const minY = Math.max(0, Math.floor(Math.min(ay, by, cy))), maxY = Math.min(height - 1, Math.ceil(Math.max(ay, by, cy)));
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (Math.abs(area) < 0.5) return;
  for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
    const px = x + 0.5, py = y + 0.5;
    const w0 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
    const w1 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
    const w2 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
    const inside = (w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0);
    if (!inside) continue;
    const offset = (y * width + x) * 4;
    if (pixels[offset + 3] > 8 && pixels[offset] < 28 && pixels[offset + 1] < 28 && pixels[offset + 2] < 28) pixels[offset + 3] = 0;
  }
}
// 鼻子上那块黑点其实是“乘色为 0、加色近白”的高光绘制层：把对应贴图三角形里的纯黑像素清成透明（不改模型文件）
function repairNoseHighlight(model) {
  const core = model.internalModel.coreModel;
  const drawables = core._model.drawables;
  const multiply = drawables.multiplyColors, screen = drawables.screenColors;
  const byTexture = {};
  for (let i = 0; i < core.getDrawableCount(); i++) {
    if (multiply[i * 4] > 0.04) continue;
    if (screen[i * 4] < 0.94 || screen[i * 4 + 1] < 0.9 || screen[i * 4 + 2] < 0.9) continue;
    (byTexture[drawables.textureIndices[i]] || (byTexture[drawables.textureIndices[i]] = [])).push(i);
  }
  Object.keys(byTexture).forEach((key) => {
    const texture = model.textures[key];
    if (!texture) return;
    const source = texture.baseTexture.resource.source;
    const width = source.naturalWidth || source.width, height = source.naturalHeight || source.height;
    const canvas = document.createElement("canvas");
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(source, 0, 0);
    const image = context.getImageData(0, 0, width, height);
    const pixels = image.data;
    byTexture[key].forEach((drawable) => {
      const uvs = core.getDrawableVertexUvs(drawable), indices = core.getDrawableVertexIndices(drawable);
      for (let t = 0; t < indices.length; t += 3) {
        const p = indices[t] * 2, q = indices[t + 1] * 2, r = indices[t + 2] * 2;
        clearBlackTriangle(pixels, width, height, uvs[p], 1 - uvs[p + 1], uvs[q], 1 - uvs[q + 1], uvs[r], 1 - uvs[r + 1]);
      }
    });
    context.putImageData(image, 0, 0);
    texture.baseTexture.resource.source = canvas;
    texture.baseTexture.update();
    const uploaded = texture.baseTexture._glTextures;
    if (uploaded) Object.keys(uploaded).forEach((id) => delete uploaded[id]);
  });
}

async function initLive2D() {
  if (app) return;
  const host = $("#pet");
  // destroy(true) 会把 canvas 从 DOM 移除；重建时先塞回 #pet 最前面
  try { if (canvas && !canvas.parentNode && host) host.insertBefore(canvas, host.firstChild); } catch {}
  app = new PIXI.Application({
    view: canvas,
    backgroundAlpha: 0,
    antialias: true,
    autoDensity: true,
    resolution: Math.min(window.devicePixelRatio || 1, 2),
    resizeTo: host,
  });
  // 开启“部件透明度曲线跟随动作”：内置 IDLE 待机动画里的冒汗/闪光/泪光等小特效才会播放（渲染库默认关掉）
  try { if (PIXI.live2d.CubismConfig) PIXI.live2d.CubismConfig.setOpacityFromMotion = true; } catch {}
  model = await PIXI.live2d.Live2DModel.from("./models/deepseek/model3.json", { autoInteract: false });
  app.stage.addChild(model);
  // pixi-live2d-display 的裁剪蒙版缓冲默认只有 256×256：带蒙版的柔光层（蓝色尾巴边缘）会被画成淡蓝色模糊方块虚影。
  // 这里把它调到 2048（下一帧重建蒙版纹理），边缘就干净了。
  try {
    const cm = model.internalModel.renderer && model.internalModel.renderer._clippingManager;
    if (cm) { cm._clippingMaskBufferSize = 2048; cm._maskTexture = null; }
  } catch (err) { console.warn("mask buffer patch failed", err); }
  try { repairNoseHighlight(model); } catch (err) { console.warn("nose repair failed", err); }
  setupEarRig();
  window.__sasayaki = { get model() { return model; }, get app() { return app; }, get core() { return model.internalModel.coreModel; } };
  fitModel();
  model.motion("Idle");
  window.addEventListener("resize", () => requestAnimationFrame(fitModel));
  app.ticker.add(onTick, null, PIXI.UPDATE_PRIORITY.LOW);
  if (hiddenNow) applyHiddenRender(true);
}

function fitModel() {
  if (!model || !app) return;
  const W = app.screen.width;
  const H = app.screen.height;
  if (!W || !H) return;
  if (fit && viewRestored && fit.W === W && fit.H === H) return; // 尺寸没变：保留当前/恢复的缩放与位置，别重置
  model.scale.set(1);
  const bw = model.width;
  const bh = model.height;
  if (!bw || !bh) return;
  // 上方给拖动条、下方给字幕+控制条留位置
  const padTop = 26;
  const padBottom = 38;
  const availH = Math.max(60, H - padTop - padBottom);
  const scale = Math.min((W * 0.98) / bw, availH / bh);
  fit = { bw, bh, scale, x: (W - bw * scale) / 2, y: padTop + (availH - bh * scale) / 2, W, H };
  if (!viewRestored && savedView) {
    // 首次加载：恢复上次记住的放大倍数与平移位置
    zoom = clamp(savedView.zoom, ZOOM_MIN, ZOOM_MAX);
    panX = savedView.panX;
    panY = savedView.panY;
    clampPan();
  } else if (preserveViewOnce) {
    preserveViewOnce = false; // 关画面又打开后的重建：保留当前缩放/平移
    clampPan();
  } else {
    zoom = 1; panX = 0; panY = 0;
  }
  viewRestored = true;
  applyView();
}
function applyView() {
  if (!model || !fit) return;
  model.scale.set(fit.scale * zoom);
  model.x = fit.x + panX;
  model.y = fit.y + panY;
}
function clampPan() {
  if (!fit || !app) return;
  const W = app.screen.width, H = app.screen.height;
  const mw = fit.bw * fit.scale * zoom, mh = fit.bh * fit.scale * zoom;
  // 放大后要能把头顶/脚底拖到画面里：只要求模型边缘仍与窗口有 15% 重叠（不再限制模型中心必须留在中间）
  let x = fit.x + panX, y = fit.y + panY;
  x = clamp(x, W * 0.15 - mw, W * 0.85);
  y = clamp(y, H * 0.15 - mh, H * 0.85);
  panX = x - fit.x;
  panY = y - fit.y;
}
function resetZoom() {
  zoom = 1; panX = 0; panY = 0;
  applyView();
  canvas.classList.remove("zoomed");
  saveView();
}
function zoomAt(px, py, next) {
  if (!model || !fit) return;
  next = clamp(next, ZOOM_MIN, ZOOM_MAX);
  if (Math.abs(next - zoom) < 1e-4) return;
  const k = next / zoom;
  const mx = fit.x + panX, my = fit.y + panY;
  zoom = next;
  if (zoom <= 1.0001) { zoom = 1; panX = 0; panY = 0; }
  else {
    panX = px - (px - mx) * k - fit.x;
    panY = py - (py - my) * k - fit.y;
    clampPan();
  }
  applyView();
  canvas.classList.toggle("zoomed", zoom > 1.0001);
  saveView();
}

/* ------------------------------ 表情 ------------------------------ */
function normalizeEmotion(raw) {
  if (!raw) return "";
  const key = String(raw).trim();
  const low = key.toLowerCase();
  if (EMOTION_EXPR[low]) return EMOTION_EXPR[low];
  if (EMOTION_EXPR[key]) return EMOTION_EXPR[key];
  if (EXPR_NAMES.includes(key)) return key;
  return "";
}

/** 本地启发式：翻译模型没给情绪（或没翻）时，根据台词关键词选表情 */
function heuristicEmotion(text) {
  const t = String(text || "");
  const rules = [
    ["爱心眼", /好き|大好き|愛して|愛|しゅき|ちゅき|エッチ|キス|ちゅっ|爱你|喜欢|么么|亲亲|吻/],
    ["脸红", /恥ずかし|照れ|きゅん|はにか|顔赤|脸红|害羞|harness|[><]／?[><]|＞＜/],
    ["流泪", /悲し|寂し|泣|涙|つら|辛い|ごめん|さようなら|さよなら|バイバイ|会えない|別れ|悲し|难过|伤心|对不起|委屈|想哭|舍不得/],
    ["黑脸", /怒|ムカ|ふざけ|嫌い|許さな|生气|讨厌|气死|不爽|哼[！!]|过分|欺负/],
    ["流冷汗", /緊張|怖|こわ|心配|不安|ドキドキ|びくびく|害怕|紧张|担心|忐忑|好怕/],
    ["圈圈眼", /(？|\?){2,}|わからな|なにこれ|困惑|不明白|疑惑|啥|懵|混乱/],
    ["屑屑眼", /ふふ|でしょ|どうだ|えっへん|ドヤ|得意|哼哼|自豪|坏笑|嘿嘿|才不是|才没有/],
    ["兔牙", /嬉し|うれし|楽しい|たのし|ありがとう|よかった|笑|わーい|やった|最高|幸せ|开心|高兴|谢谢|太好|幸福|棒|哈哈|耶[！!]?|好耶/],
  ];
  let best = "默认", bestScore = 0;
  for (const [expr, re] of rules) {
    const m = t.match(new RegExp(re.source, "g"));
    const score = m ? m.length : 0;
    if (score > bestScore) { bestScore = score; best = expr; }
  }
  return best;
}
function setExpression(expr, { fromAuto = false } = {}) {
  if (!EXPR_NAMES.includes(expr)) expr = "默认";
  currentExpr = expr;
  if (model) {
    try {
      const em = model.internalModel.motionManager.expressionManager;
      if (expr === "默认") {
        if (em && typeof em.resetExpression === "function") em.resetExpression();
      } else {
        model.expression(expr);
      }
    } catch (err) { console.warn("expression failed", expr, err); }
  }
  const label = EMOTION_LABEL[expr] || "";
  if (label) { emoBadge.hidden = false; emoBadge.textContent = label; }
  else { emoBadge.hidden = true; emoBadge.textContent = ""; }
}
const RANDOM_EXPRS = EXPR_NAMES.filter((n) => n !== "默认");
let lastRandomExpr = "";
function playRandomExpression() {
  if (playing || !model) return;
  let pick = RANDOM_EXPRS[Math.floor(Math.random() * RANDOM_EXPRS.length)];
  if (pick === lastRandomExpr && RANDOM_EXPRS.length > 1) pick = RANDOM_EXPRS[(RANDOM_EXPRS.indexOf(pick) + 1) % RANDOM_EXPRS.length];
  lastRandomExpr = pick;
  clearTimeout(resetExprTimer);
  setExpression(pick);
  reportState();
  resetExprTimer = setTimeout(() => { if (!playing) { setExpression("默认"); reportState(); } }, 2300 + Math.random() * 900);
}
function scheduleResetExpression(ms = 9000) {
  clearTimeout(resetExprTimer);
  resetExprTimer = setTimeout(() => {
    if (!playing && currentExpr !== "默认") { setExpression("默认"); reportState(); }
  }, ms);
}

/* ------------------------------ 小动作（AI 按台词自动选；WebMotion 过渡） ------------------------------ */
// 过渡动作取自 wsk-builds/deepseek-chan 的 WebMotion：切出用 To*、收回用 From*，播完回到 Idle 保持手部状态
const GESTURE_TO = { finger: ["ToFinger", 1250], grass: ["ToFoxtail", 1233], raise: ["ToRaise", 1133] };
const GESTURE_FROM = { finger: ["FromFinger", 1250], grass: ["FromFoxtail", 1133], raise: ["FromRaise", 1017] };
const GESTURE_HOLD_MS = 14000;
const GESTURE_ESCAPE_MS = 9000;
let currentGesture = "none";
let gestureToken = 0;
let gestureTimer = null;

function normalizeAction(raw) {
  const a = String(raw || "").trim().toLowerCase();
  return GESTURE_TO[a] || a === "escape" ? a : "none";
}
function clearGestureTimer() { if (gestureTimer) { clearTimeout(gestureTimer); gestureTimer = null; } }
const waitMs = (ms) => new Promise((r) => setTimeout(r, ms));
async function playMotionForce(group, ms) {
  try { await model.motion(group, 0, PIXI.live2d.MotionPriority.FORCE); } catch (err) { console.warn("motion failed", group, err); }
  if (ms) await waitMs(ms + 70);
}
async function setGesture(rawTarget, holdMs) {
  const target = normalizeAction(rawTarget);
  if (!model || target === currentGesture) return;
  const token = ++gestureToken;
  clearGestureTimer();
  const prev = currentGesture;
  try {
    if (prev !== "none" && GESTURE_FROM[prev]) {
      await playMotionForce(GESTURE_FROM[prev][0], GESTURE_FROM[prev][1]);
      if (token !== gestureToken) return;
      try { await model.motion("Idle", 0, PIXI.live2d.MotionPriority.FORCE); } catch {}
    }
    if (target === "none") { currentGesture = "none"; reportState(); return; }
    if (target === "escape") {
      try { await model.motion("Lost", 0, PIXI.live2d.MotionPriority.FORCE); } catch (err) { console.warn("motion Lost failed", err); }
    } else {
      await playMotionForce(GESTURE_TO[target][0], GESTURE_TO[target][1]);
      if (token !== gestureToken) return;
      try { await model.motion("Idle", 0, PIXI.live2d.MotionPriority.FORCE); } catch {}
    }
    if (token !== gestureToken) return;
    currentGesture = target;
    const hold = holdMs || (target === "escape" ? GESTURE_ESCAPE_MS : GESTURE_HOLD_MS);
    gestureTimer = setTimeout(() => { if (!playing) setGesture("none"); }, hold);
    reportState();
  } catch (err) { console.warn("gesture failed", err); }
}
function scheduleGestureReset(ms) {
  clearGestureTimer();
  if (currentGesture === "none") return;
  gestureTimer = setTimeout(() => { if (!playing) setGesture("none"); }, ms);
}

/* ------------------------------ 音频 ------------------------------ */
async function ensureAudio() {
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AC({ latencyHint: "interactive" });
    master = audioCtx.createGain();
    master.gain.value = 1.0;
    master.connect(audioCtx.destination);
  }
  if (audioCtx.state === "suspended") { try { await audioCtx.resume(); } catch {} }
}

function splitSentences(text) {
  const t = (text || "").replace(/\r/g, "").trim();
  if (!t) return [];
  return t.split(/(?<=[。！？!?\n])/).map((s) => s.replace(/\n+/g, " ").trim()).filter(Boolean);
}

function envelope(audio, sampleRate) {
  const hop = Math.max(1, Math.round(sampleRate * HOP_SEC));
  const n = Math.ceil(audio.length / hop);
  const env = new Float32Array(n);
  let max = 1e-6;
  for (let i = 0; i < n; i++) {
    const a = i * hop, b = Math.min(audio.length, a + hop);
    let sum = 0;
    for (let j = a; j < b; j++) sum += audio[j] * audio[j];
    const rms = Math.sqrt(sum / Math.max(1, b - a));
    env[i] = rms;
    if (rms > max) max = rms;
  }
  for (let i = 0; i < n; i++) env[i] = Math.min(1, env[i] / max);
  return env;
}

// 耳语声线（sasayaki）本身是气声合成，实测比普通声线“糙”（roughness 指标 ~2.0，yamato/mio 只有 0.7~0.9）且响度只有一半，
// 直接放会有时听着发沙/毛刺。这里做轻度柔化：一阶低通 5.2k 削高频毛刺 + 240Hz 加一点暖度 + 软限幅 + 提到正常响度（粗糙度约降 13%）。想关掉把 SOFTEN_WHISPER 改 false。
const SOFTEN_WHISPER = true;
function softenWhisper(audio, sr) {
  if (!SOFTEN_WHISPER || !audio || !audio.length || !sr) return audio;
  try {
    const n = audio.length;
    const fcHi = 5200, hiW = 0.8, fcLo = 240, loW = 0.22, drive = 1.3, target = 0.9;
    const aHi = 1 - Math.exp(-2 * Math.PI * fcHi / sr);
    const aLo = 1 - Math.exp(-2 * Math.PI * fcLo / sr);
    let lpHi = 0, lpLo = 0, peak = 0;
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = audio[i];
      lpHi += aHi * (x - lpHi);
      lpLo += aLo * (x - lpLo);
      const y = lpHi * hiW + x * (1 - hiW) + lpLo * loW;
      out[i] = y;
      const ay = Math.abs(y);
      if (ay > peak) peak = ay;
    }
    const g = peak > 1e-4 ? target / peak : 1;
    const k = Math.tanh(drive);
    for (let i = 0; i < n; i++) out[i] = Math.tanh(out[i] * g * drive) / k;
    return out;
  } catch { return audio; }
}

function buildSegments(text, spd) {
  const parts = splitSentences(text);
  const segs = [];
  const errors = [];
  for (const part of parts) {
    try {
      let res;
      try { res = speaker.speak(part, { voice: VOICE, speed: spd }); }
      catch (e1) { res = speaker.speak(part, { voice: VOICE, speed: spd }); } // 只用 sasayaki 声线，不再退回 yamato(0)
      if (!res.audio || !res.audio.length) continue;
      const sampleRate = res.sampleRate;
      const audio = softenWhisper(res.audio, sampleRate);
      segs.push({ text: part, audio, sampleRate, dur: audio.length / sampleRate, env: envelope(audio, sampleRate) });
    } catch (err) {
      console.warn("speak failed for", part, err && err.message ? err.message : err);
      errors.push(part);
    }
  }
  return { segs, errors };
}

function clearPieces() {
  for (const node of pieces.splice(0)) {
    try { node.stop(); } catch {}
    try { node.disconnect(); } catch {}
  }
}

function reportState() {
  try {
    if (ws && ws.readyState === 1) {
      ws.send(JSON.stringify({ type: "state", ready, speaking: playing, text: subtitleEl.textContent || "", emotion: currentExpr, action: currentGesture, speed, subtitles: subtitlesOn }));
    }
  } catch {}
}

function resetVisuals() {
  subtitleEl.classList.remove("show", "dim");
  currentIdx = -1;
}

function isSpeaking() { return playing || pieces.length > 0; }

function stopPlayback(reason) {
  clearPieces();
  segments = [];
  playing = false;
  currentIdx = -1;
  mouthTarget = 0;
  currentTurnId = null;
  lastSpeechEndAt = Date.now();
  resetVisuals();
  if (reason === "user") scheduleResetExpression(1500);
  scheduleGestureReset(1200);
  reportState();
}

function showSubtitle(text) {
  subtitleEl.textContent = text;
  subtitleEl.classList.add("show");
  subtitleEl.classList.remove("dim");
  reportState();
}

async function speakText(text, opts = {}) {
  const content = String(text || "").trim();
  if (!content) return;
  if (!ready) { pendingAfterReady = { text: content, ...opts }; return; }
  clearTimeout(resetExprTimer);

  const spd = Number(opts.speed) >= 0.5 ? clamp(Number(opts.speed), 0.5, 2) : speed;
  clearPieces();
  segments = [];
  playing = false;
  resetVisuals();
  currentTurnId = opts.id || String(Date.now());
  await ensureAudio();

  // 表情：调用方给的优先；否则按台词本地判断。动作同理异步执行，不阻塞出声
  const expr = normalizeEmotion(opts.emotion) || heuristicEmotion(content);
  setExpression(expr);
  setGesture(opts.action);
  reportState();

  const { segs, errors } = buildSegments(content, spd);
  if (!segs.length) {
    showSubtitle("……（この文はうまく読めませんでした）");
    subtitleEl.classList.add("dim");
    reportState();
    return;
  }

  // 排程：一句左耳、一句右耳，交替
  const now = audioCtx.currentTime + 0.12;
  let t = now;
  let toLeft = true;
  segs.forEach((seg, i) => {
    const buf = audioCtx.createBuffer(1, seg.audio.length, seg.sampleRate);
    buf.copyToChannel(seg.audio, 0);
    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    const panner = audioCtx.createStereoPanner();
    panner.pan.value = toLeft ? -0.94 : 0.94;
    const gain = audioCtx.createGain();
    const fadeIn = Math.min(0.035, seg.dur * 0.2);
    const fadeOut = Math.min(0.06, seg.dur * 0.25);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(1, t + fadeIn);
    gain.gain.setValueAtTime(1, t + seg.dur - fadeOut);
    gain.gain.linearRampToValueAtTime(0.0001, t + seg.dur);
    src.connect(panner); panner.connect(gain); gain.connect(master);
    src.start(t);
    src.stop(t + seg.dur + 0.03);
    pieces.push(src);
    seg.start = t; seg.end = t + seg.dur; seg.left = toLeft; seg.idx = i;
    t += seg.dur + 0.42;
    toLeft = !toLeft;
  });
  segments = segs;
  playEnd = segs[segs.length - 1].end;
  playing = true;
  currentIdx = -1;
  reportState();
}

function finishPlayback() {
  clearPieces();
  playing = false;
  segments = [];
  currentIdx = -1;
  mouthTarget = 0;
  currentTurnId = null;
  lastSpeechEndAt = Date.now();
  subtitleEl.classList.remove("show");
  scheduleResetExpression(8000);
  scheduleGestureReset(6000);
  reportState();
}

/* ------------------------------ 每帧 ------------------------------ */
const IDLE_GESTURES = ["finger", "grass"];
let eyeTargetX = 0, eyeTargetY = 0, eyeCurX = 0, eyeCurY = 0;
let clickLookUntil = 0, clickLookX = 0, clickLookY = 0;
const CLICK_EAR_MS = 1300;
let clickEarUntil = 0;
function lookAtClick(e) {
  clickLookX = Math.max(-1, Math.min(1, (e.clientX / Math.max(1, innerWidth)) * 2 - 1));
  clickLookY = Math.max(-1, Math.min(1, (e.clientY / Math.max(1, innerHeight)) * 2 - 1));
  clickLookUntil = performance.now() + 1400;
}
// 平滑看过去：眼睛先到（弹簧略过冲，像人眼扫过去），头随后慢慢转过去（略滞后、几乎不过冲），身体再跟一点
let lookEaseX = 0, lookEaseY = 0, lookVelX = 0, lookVelY = 0;
let headEaseX = 0, headEaseY = 0, headVelX = 0, headVelY = 0;
let lookLastMs = 0;
function stepLookSprings(nowMs, clickLooking) {
  const dt = Math.min(0.05, Math.max(0.001, (nowMs - (lookLastMs || nowMs)) / 1000));
  lookLastMs = nowMs;
  const tx = clickLooking ? clickLookX : 0;
  const ty = clickLooking ? clickLookY : 0;
  // 眼睛：ω≈18.2, ζ≈0.74 → 约 0.3s 到位，约 6% 过冲（扫过去再微微回正）
  lookVelX += (330 * (tx - lookEaseX) - 27 * lookVelX) * dt;
  lookEaseX += lookVelX * dt;
  lookVelY += (330 * (ty - lookEaseY) - 27 * lookVelY) * dt;
  lookEaseY += lookVelY * dt;
  // 头：ω≈10.5, ζ≈1.14 → 约 0.5s 到位，比眼睛慢半拍、不过冲
  headVelX += (110 * (tx - headEaseX) - 24 * headVelX) * dt;
  headEaseX += headVelX * dt;
  headVelY += (110 * (ty - headEaseY) - 24 * headVelY) * dt;
  headEaseY += headVelY * dt;
  if (!clickLooking) {
    if (Math.abs(lookEaseX) < 0.002 && Math.abs(lookVelX) < 0.01) { lookEaseX = 0; lookVelX = 0; }
    if (Math.abs(lookEaseY) < 0.002 && Math.abs(lookVelY) < 0.01) { lookEaseY = 0; lookVelY = 0; }
    if (Math.abs(headEaseX) < 0.002 && Math.abs(headVelX) < 0.01) { headEaseX = 0; headVelX = 0; }
    if (Math.abs(headEaseY) < 0.002 && Math.abs(headVelY) < 0.01) { headEaseY = 0; headVelY = 0; }
  }
}
let nextIdleAt = Date.now() + 14000;
let lastSpeechEndAt = 0;
function maybeIdleGesture() {
  if (playing || currentGesture !== "none") return;
  const now = Date.now();
  if (now < nextIdleAt || now - lastSpeechEndAt < 9000) return;
  // 待机时偶尔自己动一下：隔 16–34 秒，60% 概率来个小动作（竖食指/狗尾草），3 秒后收回
  nextIdleAt = now + 16000 + Math.random() * 18000;
  if (Math.random() < 0.4) return;
  const g = IDLE_GESTURES[Math.floor(Math.random() * IDLE_GESTURES.length)];
  setGesture(g, 3200);
}

// 自然眨眼：每次间隔随机 2.6–6.5 秒，闭合约 70ms、睁开约 110ms（原来固定 3.6 秒一次且眯 0.36 秒，看起来像一直半闭眼）
let blinkStartedAt = -1;
let nextBlinkAt = performance.now() + 1800 + Math.random() * 1800;
const BLINK_CLOSE_MS = 70;
const BLINK_OPEN_MS = 110;
function blinkAmount(now) {
  if (blinkStartedAt < 0) {
    if (now >= nextBlinkAt) blinkStartedAt = now;
    else return 1;
  }
  const el = now - blinkStartedAt;
  if (el >= BLINK_CLOSE_MS + BLINK_OPEN_MS) {
    blinkStartedAt = -1;
    nextBlinkAt = now + 2600 + Math.random() * 3900;
    // 偶尔来个连眨两下
    if (Math.random() < 0.18) nextBlinkAt = now + 180 + Math.random() * 90;
    return 1;
  }
  if (el < BLINK_CLOSE_MS) return 1 - el / BLINK_CLOSE_MS; // 1 → 0
  return (el - BLINK_CLOSE_MS) / BLINK_OPEN_MS; // 0 → 1
}

// 耳朵抖动：模型自带的 REar/LEar 参数是物理输出，被物理每帧覆盖、改它对画面几乎没影响（已实测）。
// 所以这里直接旋转耳朵部件（Part159 的 12 个 ArtMesh）的顶点：包裹 core.update，在原生算完顶点之后、渲染之前旋转。
let earAngleNow = 0;
let earRig = null;
let earRigWrapped = false;
function setupEarRig() {
  try {
    const core = model.internalModel.coreModel;
    const raw = core._model || core.model || core;
    const d = raw && raw.drawables;
    if (!d || !d.vertexPositions) return;
    const par = Array.from(d.parentPartIndices || []);
    const pids = Array.from(raw.parts ? raw.parts.ids : []);
    const rig = [];
    for (let i = 0; i < par.length; i++) {
      const part = pids[par[i]];
      if (part !== "Part159" && part !== "Part157" && part !== "Part156") continue;
      const vp = d.vertexPositions[i];
      if (!vp || !vp.length) continue;
      const n = vp.length / 2;
      let minx = 1e9, maxx = -1e9, miny = 1e9, maxy = -1e9;
      for (let k = 0; k < n; k++) { const x = vp[2 * k], y = vp[2 * k + 1]; if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y; }
      const side = (minx + maxx) / 2 < 0 ? -1 : 1; // 左耳 -1，右耳 +1（以模型坐标 x 正负区分）
      const innerX = side < 0 ? maxx : minx; // 枢轴取靠头部内侧的一端
      let px = 0, py = 0, cn = 0;
      for (let k = 0; k < n; k++) { const x = vp[2 * k], y = vp[2 * k + 1]; if (Math.abs(x - innerX) < 0.02) { px += x; py += y; cn++; } }
      if (cn) { px /= cn; py /= cn; } else { px = innerX; py = (miny + maxy) / 2; }
      rig.push({ vp, px, py, side });
    }
    if (!rig.length) return;
    earRig = rig;
    if (!earRigWrapped) {
      const origUpdate = core.update.bind(core);
      core.update = function () {
        origUpdate();
        const ang = earAngleNow;
        if (!ang || !earRig) return;
        for (const e of earRig) {
          const vp = e.vp;
          const a = ang * e.side;
          const c = Math.cos(a), sn = Math.sin(a);
          for (let k = 0; k < vp.length; k += 2) {
            const x = vp[k] - e.px, y = vp[k + 1] - e.py;
            vp[k] = e.px + x * c - y * sn;
            vp[k + 1] = e.py + x * sn + y * c;
          }
        }
      };
      earRigWrapped = true;
    }
  } catch (err) { console.warn("ear rig failed", err); }
}

function onTick() {
  if (model) {
  const cm = model.internalModel.coreModel;
  const k = playing ? 0.55 : 0.35;
  mouthCur += (mouthTarget - mouthCur) * k;
  if (Math.abs(mouthTarget - mouthCur) < 0.002) mouthCur = mouthTarget;
  try { cm.setParameterValueById("ParamMouthOpenY", Math.max(0, Math.min(1, mouthCur))); } catch {}
  // 手动眨眼：内置 IDLE 一直循环时引擎自带的 eyeBlink 不会触发。直接每帧写入 1（睁）↔ 短暂 0（闭），
  // 不要用 multiplyParameterValueById（会累积残留，导致一直闭眼）
  const bl = blinkAmount(performance.now());
  try {
    cm.setParameterValueById("ParamEyeLOpen", bl);
    cm.setParameterValueById("ParamEyeROpen", bl);
  } catch {}
  // 平滑视线/转头：每帧推进弹簧（眼睛快、带头过冲；头慢半拍随后跟上；结束时平滑收回）
  const nowMsTick = performance.now();
  const clickLookingTick = nowMsTick < clickLookUntil;
  stepLookSprings(nowMsTick, clickLookingTick);
  // 待机小动作：轻轻歪头、视线游移、身体微晃（配合内置 IDLE 动作，说话时让位给表情/口型）
  if (!playing) {
    const t = nowMsTick / 1000;
    try {
      // 平时眼睛轻轻自然游移；点击时在游移上叠加平滑注视量 lookEase（由弹簧驱动）
      eyeCurX += (0.3 * Math.sin(t * 0.5) + 0.12 * Math.sin(t * 0.9) - eyeCurX) * 0.12;
      eyeCurY += (0.16 * Math.sin(t * 0.4 + 2) - eyeCurY) * 0.12;
      const eyeX = clamp(eyeCurX + lookEaseX * 0.92, -1, 1);
      const eyeY = clamp(-(eyeCurY + lookEaseY * 0.92), -1, 1);
      // ⚠️ 转头/俯仰/身体要用「控制量」AngleX/Y/Z、PositionX/Y（物理输入）：ParamAngleX/ParamBodyAngleX 是物理输出，写了下一帧就被覆盖（实测头完全不动）
      cm.setParameterValueById("AngleX", 4.5 * Math.sin(t * 0.33) + 1.8 * Math.sin(t * 0.71 + 1.3) + headEaseX * 26);
      // AngleY 正=抬头、负=低头（实测）：鼠标在上方 ny<0 → headEaseY<0 → 要抬头(正)，所以取负号
      cm.setParameterValueById("AngleY", 2.2 * Math.sin(t * 0.27 + 0.6) + 0.8 * Math.sin(t * 0.6) - headEaseY * 22);
      cm.setParameterValueById("AngleZ", 2.0 * Math.sin(t * 0.21 + 0.4) - headEaseX * 6);
      cm.setParameterValueById("ParamEyeBallX", eyeX);
      cm.setParameterValueById("ParamEyeBallY", eyeY);
      cm.setParameterValueById("PositionX", 1.6 * Math.sin(t * 0.29) + headEaseX * 8);
      cm.setParameterValueById("PositionY", headEaseY * 5);
      // 耳朵：平时每隔几秒轻轻抖几下；点击后再额外急促抖 1.3 秒（旋转耳朵网格顶点，弧度制）
      let earTwitch = Math.sin(t * 23) * 0.6 * Math.pow(Math.max(0, Math.sin(t * 0.95 + 1.2)), 6);
      const nowMs2 = performance.now();
      if (nowMs2 < clickEarUntil) {
        const k = (clickEarUntil - nowMs2) / CLICK_EAR_MS; // 1 → 0 衰减
        earTwitch += Math.sin((nowMs2 / 1000) * 34) * 1.15 * k;
      }
      earAngleNow = earTwitch * 0.2; // 弧度：平时约 ±7°，点击瞬间最大约 ±20°
    } catch {}
    maybeIdleGesture();
  } else {
    earAngleNow = 0;
    // 说话时被点了桌面/她自己：同样平滑地看过去（眼睛先到、头随后跟上）
    if (Math.abs(lookEaseX) + Math.abs(lookEaseY) + Math.abs(headEaseX) + Math.abs(headEaseY) > 0.001) {
      try {
        cm.setParameterValueById("ParamEyeBallX", clamp(lookEaseX * 0.92, -1, 1));
        cm.setParameterValueById("ParamEyeBallY", clamp(-lookEaseY * 0.92, -1, 1));
        cm.setParameterValueById("AngleX", headEaseX * 26);
        cm.setParameterValueById("AngleY", -headEaseY * 22);
        cm.setParameterValueById("AngleZ", -headEaseX * 6);
        cm.setParameterValueById("PositionX", headEaseX * 8);
        cm.setParameterValueById("PositionY", headEaseY * 5);
      } catch {}
    }
  }
  } // end if (model)：画面关闭时 model=null，但语音调度/字幕/结束检测仍靠定时器调用 onTick 继续

  if (!playing || !audioCtx) return;
  const now = audioCtx.currentTime;
  if (now > playEnd + 0.3) { finishPlayback(); return; }
  let seg = null;
  for (const s of segments) { if (now >= s.start - 0.02 && now < s.end + 0.18) { seg = s; break; } }
  if (!seg) {
    mouthTarget = 0;
    subtitleEl.classList.add("dim");
    return;
  }
  if (currentIdx !== seg.idx) { currentIdx = seg.idx; showSubtitle(seg.text); }
  const active = now >= seg.start && now < seg.end + 0.02;
  if (active) {
    const pos = Math.max(0, now - seg.start);
    const i = Math.min(seg.env.length - 1, Math.floor(pos / HOP_SEC));
    mouthTarget = Math.pow(seg.env[i] || 0, 0.55);
    subtitleEl.classList.remove("dim");
  } else {
    mouthTarget = 0;
  }
}

/* ------------------------------ 语速 ------------------------------ */
function applySpeed(v, { persist = true, notify = true } = {}) {
  speed = clamp(Number(v) || 0.95, 0.7, 1.3);
  speedEl.value = String(speed);
  speedValEl.textContent = speed.toFixed(2) + "×";
  if (persist) { try { localStorage.setItem("sasayaki.speed", String(speed)); } catch {} }
  if (notify) reportState();
}
speedEl.addEventListener("input", () => applySpeed(speedEl.value));

/* ------------------------------ WebSocket 控制 ------------------------------ */
let ws = null;
let wsRetry = 0;
function connectWs() {
  try { ws = new WebSocket(`ws://${location.host}/ws`); } catch { setTimeout(connectWs, 800); return; }
  ws.addEventListener("open", () => { wsRetry = 0; reportState(); });
  ws.addEventListener("message", (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (!m || !m.type) return;
    if (m.type === "hello") {
      if (m.clickThrough !== undefined && clickToggleBtn) { clickToggleBtn.classList.toggle("on", !!m.clickThrough); clickToggleBtn.textContent = m.clickThrough ? "穿透开" : "穿透"; }
      if (m.opacity !== undefined) applyOpacityUi(m.opacity);
      if (m.muted !== undefined) applyMuteUi(!!m.muted);
      if (m.hidden !== undefined) applyHiddenRender(!!m.hidden);
    } else if (m.type === "mute") {
      applyMuteUi(!!m.muted);
    } else if (m.type === "visibility") {
      applyHiddenRender(!!m.hidden);
    } else if (m.type === "speak") {
      if (!muted) speakText(m.text, { emotion: m.emotion, action: m.action, speed: m.speed, id: m.id });
    } else if (m.type === "stop") {
      stopPlayback("user");
    } else if (m.type === "emotion") {
      setExpression(normalizeEmotion(m.emotion) || "默认");
      reportState();
    } else if (m.type === "speed") {
      applySpeed(m.speed);
    } else if (m.type === "pointer") {
      eyeTargetX = Math.max(-1, Math.min(1, Number(m.nx) || 0));
      eyeTargetY = Math.max(-1, Math.min(1, Number(m.ny) || 0));
    } else if (m.type === "lookAt") {
      // 主进程监听到桌面任意位置的左键点击 → 归一化窗口坐标(-1..1)，眼睛和头看过去约 1.2 秒
      clickLookX = Math.max(-1, Math.min(1, Number(m.nx) || 0));
      clickLookY = Math.max(-1, Math.min(1, Number(m.ny) || 0));
      clickLookUntil = performance.now() + 1400;
    } else if (m.type === "opacity") {
      applyOpacityUi(m.opacity);
    } else if (m.type === "clickthrough") {
      const on = !!m.enabled;
      if (clickToggleBtn) { clickToggleBtn.classList.toggle("on", on); clickToggleBtn.textContent = on ? "穿透开" : "穿透"; }
      const hk = String(m.hotkey || "").replace("CommandOrControl", "Ctrl").replace(/\+/g, "+");
      showToast(on ? "鼠标穿透：开" + (hk && hk !== "NONE" ? "（" + hk + " 切回）" : "（没有可用热键！用接口关闭）") : "鼠标穿透：关（可点击）");
    }
  });
  ws.addEventListener("close", () => { ws = null; wsRetry++; setTimeout(connectWs, Math.min(3000, 400 + wsRetry * 300)); });
  ws.addEventListener("error", () => {});
}

/* ------------------------------ 窗口拖动 / 改大小 / 缩放 ------------------------------ */
function bindWindowGestures() {
  // 顶部拖动条：始终拖窗口
  dragBar.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try { dragBar.setPointerCapture(e.pointerId); } catch {}
    window.petWin?.dragStart();
  });
  const endBar = (e) => { try { dragBar.releasePointerCapture(e.pointerId); } catch {} window.petWin?.opEnd(); };
  dragBar.addEventListener("pointerup", endBar);
  dragBar.addEventListener("pointercancel", endBar);

  // 八向把手：拖窗改大小
  for (const h of document.querySelectorAll(".rz")) {
    h.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      try { h.setPointerCapture(e.pointerId); } catch {}
      window.petWin?.resizeStart(h.dataset.dir);
    });
    const end = (e) => { try { h.releasePointerCapture(e.pointerId); } catch {} window.petWin?.opEnd(); };
    h.addEventListener("pointerup", end);
    h.addEventListener("pointercancel", end);
  }

  // 右键菜单（停止 / 隐藏 / 退出）
  document.addEventListener("contextmenu", (e) => { e.preventDefault(); window.petWin?.menu(); });
}

function bindCanvasGestures() {
  // 滚轮：以指针为中心缩放角色
  $("#pet").addEventListener("wheel", (e) => {
    if (!model || !fit) return;
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const dy = clamp(e.deltaY, -240, 240);
    zoomAt(e.clientX - rect.left, e.clientY - rect.top, zoom * Math.exp(-dy * 0.0015));
  }, { passive: false });

  canvas.addEventListener("pointerdown", (e) => {
    if (!model || e.button !== 0) return;
    e.preventDefault();
    try { canvas.setPointerCapture(e.pointerId); } catch {}
    if (zoom > 1.0001) {
      drag = { mode: "pan", x: e.clientX, y: e.clientY, sx: e.screenX, sy: e.screenY, wasSpeaking: playing, moved: 0 };
      canvas.classList.add("dragging");
    } else {
      // 先不拖窗口：等真的移动超过 4px 才开始拖；否则 pointerdown 就调 setBounds 会打断点击，导致点她没反应
      drag = { mode: "window-pending", sx: e.screenX, sy: e.screenY, wasSpeaking: playing };
    }
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!drag) return;
    if (drag.mode === "window-pending") {
      const moved = Math.abs(e.screenX - drag.sx) + Math.abs(e.screenY - drag.sy);
      if (moved >= 4) { drag.mode = "window"; window.petWin?.dragStart(); }
      return;
    }
    if (drag.mode !== "pan") return;
    drag.moved += Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y);
    panX += e.clientX - drag.x;
    panY += e.clientY - drag.y;
    drag.x = e.clientX; drag.y = e.clientY;
    clampPan();
    applyView();
  });
  const endCanvas = (e) => {
    if (!drag) return;
    const d = drag; drag = null;
    try { canvas.releasePointerCapture(e.pointerId); } catch {}
    if (d.mode === "pan") {
      canvas.classList.remove("dragging");
      const movedPan = d.moved + Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y);
      if (movedPan < 5) {
        // 放大后轻点（几乎没移动）= 同样算点击：停朗读 + 看向点击处 + 随机表情 + 耳朵抖
        if (d.wasSpeaking) stopPlayback("user");
        lookAtClick(e);
        clickEarUntil = performance.now() + CLICK_EAR_MS;
        playRandomExpression();
      } else saveView();
      return;
    }
    if (d.mode === "window") { window.petWin?.opEnd(); return; } // 真的拖了窗口：不算点击
    // window-pending 松手 = 点击她：停朗读（若在说）＋ 看点击处 ＋ 随机表情几秒 ＋ 耳朵抖
    if (d.wasSpeaking) stopPlayback("user");
    lookAtClick(e);
    clickEarUntil = performance.now() + CLICK_EAR_MS;
    playRandomExpression();
  };
  canvas.addEventListener("pointerup", endCanvas);
  canvas.addEventListener("pointercancel", endCanvas);

  canvas.addEventListener("dblclick", (e) => { e.preventDefault(); resetZoom(); });
}

/* ------------------------------ 启动 ------------------------------ */
async function boot() {
  applySpeed(speed, { persist: false, notify: false });
  stopBtn.addEventListener("click", () => stopPlayback("user"));
  muteToggleBtn?.addEventListener("click", async () => {
    try { await fetch("/api/mute", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ muted: !muted }) }); } catch {}
  });
  hideBtn?.addEventListener("click", async () => {
    try { await fetch("/api/hide", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) }); } catch {}
  });
  subToggleBtn?.addEventListener("click", () => {
    subtitlesOn = !subtitlesOn;
    try { localStorage.setItem("sasayaki.subtitle", subtitlesOn ? "1" : "0"); } catch {}
    applySubtitlePref();
    if (subtitlesOn) showToast("字幕：开", 1200);
  });
  // 透明度：悬停控制条第二行滑块（拖动时即时生效，主进程广播回来 & 记住到 state.json）
  opacityEl?.addEventListener("input", () => {
    const v = Number(opacityEl.value);
    if (opacityValEl) opacityValEl.textContent = Math.round(v * 100) + "%";
    fetch("/api/opacity", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ opacity: v }) }).catch(() => {});
  });
  let bootPing = null;
  try { bootPing = await (await fetch("/api/ping")).json(); } catch {}
  if (bootPing) { applyOpacityUi(bootPing.opacity); if (bootPing.muted !== undefined) applyMuteUi(!!bootPing.muted); if (bootPing.hidden) hiddenNow = true; }
  clickToggleBtn?.addEventListener("click", async () => {
    try {
      await fetch("/api/clickthrough", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: true }) });
    } catch {}
  });
  // 透明窗口长时间/频繁改透明度后，Chromium 偶尔会把 WebGL 上下文弄丢（画面冻住=没有待机动作）。监听并自动重载页面恢复
  canvas.addEventListener("webglcontextlost", (e) => {
    if (hiddenNow) return; // 关画面时是我们主动 loseContext 释放显存，别触发整页重载
    try { e.preventDefault(); } catch {}
    console.warn("webgl context lost - reloading pet page");
    setTimeout(() => { try { location.reload(); } catch {} }, 700);
  }, false);
  bindWindowGestures();
  bindCanvasGestures();
  connectWs();
  applySubtitlePref();

  if (hiddenNow) {
    // 以“关画面”状态启动：先不建 Live2D（省显存/内存），只加载语音；等切回画面时再 initLive2D
    loadingEl.classList.add("hidden");
  } else {
    initLive2D()
      .then(() => { if (ready) loadingEl.classList.add("hidden"); })
      .catch((err) => {
        console.error("Live2D load failed:", err);
        loadingEl.textContent = "角色加载失败";
        loadingEl.style.color = "#ff9b9b";
      });
  }

  try {
    const res = await fetch("./models/sasayaki/chibi-tts-sasayaki-int8.gguf");
    if (!res.ok) throw new Error("model " + res.status);
    const bytes = new Uint8Array(await res.arrayBuffer());
    speaker = await loadTts(bytes, { base: "./models" });
    ready = true;
    loadingEl.classList.add("hidden");
    reportState();
    if (pendingAfterReady) {
      const p = pendingAfterReady; pendingAfterReady = null;
      speakText(p.text, p);
    }
  } catch (err) {
    console.error("TTS load failed:", err);
    loadingEl.textContent = "声音加载失败";
    loadingEl.style.color = "#ff9b9b";
  }
}

boot().catch((err) => console.error(err));
