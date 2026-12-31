// 与桌宠窗口通信的小客户端：确保它在运行（必要时拉起 Electron），并发送 说话/停止/表情/语速/显示隐藏 指令
import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { spawn, execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

export const PET_PORT = Number(process.env.SASAPET_PORT || 8790);

function request(method, apiPath, body, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(
      { host: "127.0.0.1", port: PET_PORT, path: apiPath, method, headers: { "Content-Type": "application/json", ...(data ? { "Content-Length": data.length } : {}) }, timeout: timeoutMs },
      (res) => {
        let s = "";
        res.on("data", (d) => (s += d));
        res.on("end", () => {
          try { resolve(JSON.parse(s || "{}")); } catch { resolve({ ok: res.statusCode < 300 }); }
        });
      }
    );
    req.on("timeout", () => { req.destroy(new Error("timeout")); });
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

export async function pingPet() {
  try { const r = await request("GET", "/api/ping", undefined, 1500); return r && r.ok ? r : null; } catch { return null; }
}

function electronExe(petDir) {
  const base = path.join(petDir, "node_modules", "electron", "dist");
  if (process.platform === "win32") return path.join(base, "electron.exe");
  if (process.platform === "darwin") return path.join(base, "Electron.app", "Contents", "MacOS", "Electron");
  return path.join(base, "electron");
}

function cleanEnv() {
  const env = { ...process.env };
  // WorkBuddy / DSH 自己可能是 Electron，会注入这些变量让 electron.exe 变成普通 Node
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  delete env.ELECTRON_NO_ATTACH_CONSOLE;
  return env;
}

/** DSH 会把 profile 目录标成 Low 完整性：从那里启动的 Electron 子进程（鼠标监听用的 PowerShell）读不到全局键鼠状态
 *  （桌面点击看向功能失效）。而装进 profile 的 electron.exe 若不提权还会因建不了单实例锁文件秒退。
 *  处理：① 运行前把 exe 的完整性显式提到 Medium；② 如果 pet 目录在 DSH profile 里，把它镜像到非沙盒目录（%LOCALAPPDATA%\\asmr-deepseek-chan\\pet）再从那里启动。 */
function ensureExecutableIntegrity(exe) {
  if (process.platform !== "win32") return;
  try { execFileSync("icacls", [exe, "/setintegritylevel", "Medium"], { stdio: "ignore", windowsHide: true, timeout: 5000 }); } catch {}
}

function stampOfPet(dir) {
  const parts = [];
  for (const rel of ["main.js", "pet.js", "pet.html", "pet.css", "preload.cjs", "mousewatch.ps1", "package.json", "package-lock.json"]) {
    try { const st = fs.statSync(path.join(dir, rel)); parts.push(`${rel}:${st.size}:${Math.round(st.mtimeMs)}`); } catch { parts.push(`${rel}:-`); }
  }
  for (const rel of ["models/deepseek/model3.json", "models/deepseek/大肥鱼.moc3", "models/sasayaki/chibi-tts-sasayaki-int8.gguf"]) {
    try { const st = fs.statSync(path.join(dir, rel)); parts.push(`${rel}:${st.size}`); } catch {}
  }
  return parts.join("|");
}

function runtimePetDir(srcPetDir, log) {
  try {
    if (process.platform !== "win32") return srcPetDir;
    const src = path.resolve(srcPetDir);
    const profileRoot = path.join(os.homedir(), ".dsh", "profiles").toLowerCase();
    if (!src.toLowerCase().startsWith(profileRoot)) return src; // 不在 DSH profile 沙盒目录里：直接用
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const dest = path.join(base, "asmr-deepseek-chan", "pet");
    const stampFile = path.join(dest, ".stamp");
    const want = stampOfPet(src);
    try {
      if (fs.existsSync(path.join(dest, "node_modules", "electron", "dist", "electron.exe")) && fs.readFileSync(stampFile, "utf8") === want) return dest;
    } catch {}
    log("mirroring pet out of DSH profile", { from: src, to: dest });
    try { fs.rmSync(dest, { recursive: true, force: true }); } catch {}
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.cpSync(src, dest, { recursive: true });
    try { fs.writeFileSync(stampFile, want); } catch {}
    return dest;
  } catch (e) {
    try { log("mirror pet failed, fallback to plugin dir", String((e && e.message) || e)); } catch {}
    return srcPetDir;
  }
}

let spawnedChild = null; // 本进程拉起的桌宠（已存在则复用，不会记录）

export async function ensurePet(petDir, { log = () => {} } = {}) {
  const alive = await pingPet();
  if (alive) return alive;
  const runDir = runtimePetDir(petDir, log);
  const exe = electronExe(runDir);
  if (!fs.existsSync(exe)) throw new Error(`找不到 Electron 运行时：${exe}`);
  // ⚠️ 正常目录绝不能把 exe 设成 Medium：进程降到 Medium 后读不到前台 High 完整性窗口里的全局按键（桌面点击看向会失效）。
  // 只有仍留在 DSH profile 沙盒目录（镜像失败回退）时才提 Medium，避免 Low 建不了单实例锁秒退。
  try {
    const prof = path.join(os.homedir(), ".dsh", "profiles").toLowerCase();
    if (runDir.toLowerCase().startsWith(prof)) ensureExecutableIntegrity(exe);
  } catch {}
  log("spawning pet", exe);
  const child = spawn(exe, [runDir, "--no-sandbox"], { cwd: runDir, env: cleanEnv(), detached: true, stdio: "ignore", windowsHide: false });
  child.unref();
  spawnedChild = child;
  for (let i = 0; i < 50; i++) {
    await sleep(400);
    const st = await pingPet();
    if (st) return st;
  }
  throw new Error("桌宠启动超时（Electron 没有响应 127.0.0.1:" + PET_PORT + "）");
}

/** 关掉「本插件自己拉起来」的桌宠（宿主退出/插件卸载时调用；复用别人拉起的实例则不动） */
export function killSpawnedPet() {
  const c = spawnedChild;
  spawnedChild = null;
  if (!c || !c.pid) return false;
  try {
    if (process.platform === "win32") {
      execFileSync("taskkill", ["/PID", String(c.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 3000 });
    } else {
      try { c.kill(); } catch {}
    }
    return true;
  } catch { return false; }
}

export async function petSpeak({ text, emotion, action, speed, id }) {
  return request("POST", "/api/speak", { text, emotion, action, speed, id }, 8000);
}
export async function petStop() { return request("POST", "/api/stop", {}, 4000); }
export async function petEmotion(emotion) { return request("POST", "/api/emotion", { emotion }, 4000); }
export async function petSpeed(speed) { return request("POST", "/api/speed", { speed }, 4000); }
export async function petShow() { return request("POST", "/api/show", {}, 4000); }
export async function petHide() { return request("POST", "/api/hide", {}, 4000); }
