#!/usr/bin/env node
// 一次性准备脚本：把桌宠运行所需的依赖/第三方资源拉到 pet/ 对应位置。
// 用法（仓库根目录）： node scripts/setup-pet.mjs
// 可选环境变量：NPM_REGISTRY（默认官方源）、ELECTRON_MIRROR（Electron 下载镜像）、
//              SKIP_MODELS=1（只装依赖与 vendor，不下载词典）、HF_ENDPOINT（默认 https://huggingface.co）
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PET = path.join(ROOT, "pet");
const VENDOR = path.join(PET, "vendor");
const MODELS = path.join(PET, "models");
const REG = process.env.NPM_REGISTRY || "";
const NPX = process.platform === "win32" ? "npm.cmd" : "npm";

function run(cmd, args, cwd = ROOT, env = process.env) {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit", env, shell: process.platform === "win32" });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} 退出码 ${r.status}`);
}
function ok(msg) { console.log("  [ok] " + msg); }
function warn(msg) { console.log("  [!!] " + msg); }

async function download(url, dest, { optional = false } = {}) {
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const res = await fetch(url, { redirect: "follow" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 16) throw new Error("空文件");
    fs.writeFileSync(dest, buf);
    ok(`${path.relative(ROOT, dest)} (${(buf.length / 1024).toFixed(0)} KB)`);
    return true;
  } catch (e) {
    if (optional) { warn(`可选下载失败：${url}（${e.message}）`); return false; }
    throw new Error(`下载失败 ${url}：${e.message}`);
  }
}

function copyFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}
function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b); else copyFile(a, b);
  }
}

async function main() {
  console.log("== 1/5 桌宠依赖（Electron + ws）==");
  if (fs.existsSync(path.join(PET, "node_modules", "electron", "dist")) && fs.existsSync(path.join(PET, "node_modules", "ws"))) {
    ok("pet/node_modules 已存在，跳过");
  } else {
    const args = ["install", "--no-audit", "--no-fund"];
    if (REG) args.push("--registry", REG);
    run(NPX, args, PET);
    ok("pet/node_modules 安装完成");
  }

  console.log("== 2/5 浏览器运行库（PixiJS / pixi-live2d-display / chibi-runtime / Cubism Core）==");
  const needPixi = !fs.existsSync(path.join(VENDOR, "pixi.min.js"));
  const needChibi = !fs.existsSync(path.join(VENDOR, "chibi", "js", "tts.mjs"));
  if (needPixi || needChibi) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sasayaki-vendor-"));
    try {
      const args = ["install", "--no-audit", "--no-fund", "--prefix", tmp, "pixi.js@6.5.10", "pixi-live2d-display@0.4.0", "chibi-runtime@0.4.0"];
      if (REG) args.push("--registry", REG);
      run(NPX, args, tmp);
      const nm = path.join(tmp, "node_modules");
      copyFile(path.join(nm, "pixi.js", "dist", "browser", "pixi.min.js"), path.join(VENDOR, "pixi.min.js"));
      ok("vendor/pixi.min.js");
      copyFile(path.join(nm, "pixi-live2d-display", "dist", "cubism4.min.js"), path.join(VENDOR, "pixi-live2d-display.cubism4.min.js"));
      ok("vendor/pixi-live2d-display.cubism4.min.js");
      copyDir(path.join(nm, "chibi-runtime", "js"), path.join(VENDOR, "chibi", "js"));
      copyDir(path.join(nm, "chibi-runtime", "dist", "tts"), path.join(VENDOR, "chibi", "dist", "tts"));
      copyDir(path.join(nm, "chibi-runtime", "dist", "yomi"), path.join(VENDOR, "chibi", "dist", "yomi"));
      ok("vendor/chibi/*（js / dist/tts / dist/yomi）");
    } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
  } else ok("vendor 已存在，跳过 npm 包部分");
  if (!fs.existsSync(path.join(VENDOR, "live2dcubismcore.min.js"))) {
    await download("https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js", path.join(VENDOR, "live2dcubismcore.min.js"));
  } else ok("vendor/live2dcubismcore.min.js");

  console.log("== 3/5 读音模型 chibi-yomi（HuggingFace simulacra-inc/chibi-yomi，固定版本）==");
  const HF = (process.env.HF_ENDPOINT || "https://huggingface.co").replace(/\/+$/, "");
  const REV = "d76d99c3c193db5bdd3086cb1723e80fb70749fd";
  if (process.env.SKIP_MODELS === "1") warn("SKIP_MODELS=1，跳过");
  else {
    const yomi = path.join(MODELS, "chibi-yomi");
    if (!fs.existsSync(path.join(yomi, "words.tsv"))) await download(`${HF}/simulacra-inc/chibi-yomi/resolve/${REV}/words.tsv`, path.join(yomi, "words.tsv"));
    else ok("models/chibi-yomi/words.tsv 已存在");
    if (!fs.existsSync(path.join(yomi, "chibi-runtime", "chibi-yomi-int4.gguf"))) await download(`${HF}/simulacra-inc/chibi-yomi/resolve/${REV}/chibi-runtime/chibi-yomi-int4.gguf`, path.join(yomi, "chibi-runtime", "chibi-yomi-int4.gguf"));
    else ok("models/chibi-yomi/chibi-runtime/chibi-yomi-int4.gguf 已存在");
  }

  console.log("== 4/5 角色配置 + 过渡动作（可选从 wsk-builds/deepseek-chan 拉 WebMotion）==");
  const ds = path.join(MODELS, "deepseek");
  copyFile(path.join(ROOT, "presets", "deepseek", "model3.json"), path.join(ds, "model3.json"));
  ok("models/deepseek/model3.json（仓库自带预设）");
  const wm = ["to-raise", "from-raise", "to-foxtail", "from-foxtail", "to-finger", "from-finger"];
  const wmBase = "https://raw.githubusercontent.com/wsk-builds/deepseek-chan/main/DeepSeek/WebMotion";
  for (const n of wm) {
    const dest = path.join(ds, "WebMotion", `${n}.motion3.json`);
    if (fs.existsSync(dest)) { ok(`WebMotion/${n}.motion3.json 已存在`); continue; }
    await download(`${wmBase}/${n}.motion3.json`, dest, { optional: true });
  }

  console.log("== 5/5 检查必须由你本地提供的模型文件 ==");
  const missing = [];
  const dsNeed = [
    "大肥鱼.moc3", "大肥鱼.physics3.json", "大肥鱼.cdi3.json", "使用须知.md",
    "大肥鱼.4096/texture_00.png", "大肥鱼.4096/texture_01.png", "大肥鱼.4096/texture_02.png", "大肥鱼.4096/texture_03.png", "大肥鱼.4096/texture_04.png",
    "Animation/IDLE.motion3.json", "Animation/脱捕.motion3.json",
  ];
  for (const f of dsNeed) if (!fs.existsSync(path.join(ds, f))) missing.push("pet/models/deepseek/" + f);
  if (!fs.existsSync(path.join(ds, "Exp3")) || !fs.readdirSync(path.join(ds, "Exp3")).some((f) => f.endsWith(".exp3.json"))) missing.push("pet/models/deepseek/Exp3/*.exp3.json");
  if (!fs.existsSync(path.join(MODELS, "sasayaki", "chibi-tts-sasayaki-int8.gguf"))) missing.push("pet/models/sasayaki/chibi-tts-sasayaki-int8.gguf");
  if (missing.length) {
    console.log("\n还缺以下文件（不随仓库分发，请自行获取后放到对应位置）：");
    for (const m of missing) console.log("  - " + m);
    console.log(`
获取方式：
  1) DeepSeek-chan（大肥鱼）Live2D 模型：https://github.com/YJackie-Li/DeepSeek-chan
     按原作者「使用须知」使用（禁止二次分发模型文件）。把 大肥鱼.moc3 / 大肥鱼.physics3.json / 大肥鱼.cdi3.json /
     大肥鱼.4096/ / Animation/ / Exp3/ 复制到 pet/models/deepseek/，再用本仓库 presets/deepseek/model3.json 覆盖 model3.json
  2) 852話「sasayaki」耳语声线：https://booth.pm/ja/items/9443157
     下载 chibi-tts-sasayaki-oneesan 配布包，取 gguf/chibi-tts-sasayaki-int8.gguf 放到 pet/models/sasayaki/
`);
  } else ok("模型文件齐全");

  console.log("\n全部完成。把本目录以 link 方式加进 DSH profile 并重启 DSH 即可（见 README「安装」）。");
}

main().catch((e) => { console.error("\n[失败] " + e.message); process.exit(1); });
