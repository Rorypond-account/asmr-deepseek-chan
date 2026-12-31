// 与桌宠窗口通信的小客户端：确保它在运行（必要时拉起 Electron），并发送 说话/停止/表情/语速/显示隐藏 指令
import http from "node:http";
import path from "node:path";
import fs from "node:fs";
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
  // DSH 这份用独立档案目录（%APPDATA%\sasayaki-pet-dsh）：窗口位置/缩放/字幕/语速不与 WorkBuddy 那份混在一起，首次打开是默认状态
  env.SASAPET_PROFILE = process.env.SASAPET_PROFILE || "dsh";
  return env;
}

let spawnedChild = null; // 本进程拉起的桌宠（已存在则复用，不会记录）

/** DSH 沙箱会把 profile 目录标成 Low 完整性，装在那里的 electron.exe 会继承 Low 标签并在
 *  Low IL 下运行，Chromium 因此无法在 %APPDATA% 建单实例锁文件（Lock file can not be created，
 *  随后秒退）。启动前把 electron.exe 的完整性级别显式提到 Medium，避免装进 profile 后起不来。 */
function ensureExecutableIntegrity(exe) {
  if (process.platform !== "win32") return;
  try {
    execFileSync("icacls", [exe, "/setintegritylevel", "Medium"], { stdio: "ignore", windowsHide: true, timeout: 5000 });
  } catch {}
}

export async function ensurePet(petDir, { log = () => {} } = {}) {
  const alive = await pingPet();
  if (alive) return alive;
  const exe = electronExe(petDir);
  if (!fs.existsSync(exe)) throw new Error(`找不到 Electron 运行时：${exe}`);
  ensureExecutableIntegrity(exe);
  log("spawning pet", exe);
  const child = spawn(exe, [petDir, "--no-sandbox"], { cwd: petDir, env: cleanEnv(), detached: true, stdio: "ignore", windowsHide: false });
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
