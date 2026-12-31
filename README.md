# asmr大肥鱼 · dsh-sasayaki-pet

给 **DeepSeek Harness (DSH)** 用的本地插件：监听 DSH 助手的**最终回复**，在后台用 **DSH 当前正在使用的模型**（新开一次独立请求，不占对话上下文、不在聊天窗口里显示译文）翻译成日语并带情绪/动作标签，然后让桌面上的 **DeepSeek-chan（大肥鱼）Live2D** 透明小窗用 **852話「sasayaki」耳语声线**念给你听——左右耳交替、口型同步、按情绪换表情、按语气做小动作。

**目录名**：`dsh-sasayaki-pet`（`package.json` 里为 `@local/dsh-sasayaki-pet`，作为本地 bundle 挂进 DSH）。

---

## 功能

- **自动朗读**：每条助手最终回复 → 后台翻译成自然口语日语 `{ja, emotion, action}` → 桌宠耳语念出；带工具调用的中间步骤不会念。
- **用 DSH 自己的模型**：从 `request/header` 事件记下本会话的 `provider/model` 路由，调宿主 `ctx.llm` 发起独立翻译请求，推理档选该模型最低档（不思考）；`ctx.llm` 失败时才回退到配置的 OpenAI 兼容 HTTP 端点。
- **文本清洗**：送翻译前先去掉代码块、行内代码/路径、URL、Markdown 标记等不念的内容，翻译更快、更口语。
- **只念人话、不占上下文**：翻译请求独立于对话，不会出现在聊天记录里，也不会污染 DSH 上下文。
- **Live2D 桌宠**（Electron 透明置顶窗）：
  - 只用 **sasayaki** 耳语声线；按句左耳 / 右耳交替；口型跟随音量包络；逐句日语字幕（可开关）。
  - 表情自动：love/shy/sad/angry/nervous/confused/smug/happy/... → 爱心眼、脸红、流泪、黑脸、流冷汗、圈圈眼、屑屑眼、兔牙、＞＜ 等 9 个。
  - 小动作自动：`finger` 竖食指 / `grass` 狗尾草 / `escape` 慌张扑腾（带过渡动画，自动收回）。
  - 待机：眨眼、呼吸、轻微歪头、耳朵轻颤、偶尔自己比个手势。
  - **点击桌面任意位置** → 眼睛先看过去、头随后转过去（左右侧脸 / 抬头低头）；**点击桌宠** → 随机换表情 + 耳朵快速抖动 + 眼神看点击处。
  - 可拖动、拖边改大小、滚轮缩放（1–5×，双击复位）、透明度滑块、语速 0.70–1.30、鼠标穿透（热键切换）、窗口位置/缩放/设置自动记住。
  - 全局左键监听、鼠标穿透热键等仅在 Windows 下验证；macOS/Linux 未适配（会退化为仅窗口内交互）。

## 环境要求

- Windows 10/11（当前唯一验证过的平台）
- Node.js ≥ 22（DSH 桌面端自带环境通常满足）
- DSH Desktop（需要 cordis 插件 + `ctx.llm` 服务；本插件通过 `dsh.bundle.patch` 注册）
- 首次需联网执行准备脚本（下载 Electron、前端库、读音模型）

## 仓库结构

```
index.js                 DSH 插件入口：apply(ctx, config)，监听 session/event，调用 ctx.llm 翻译
cordis.patch.yml         bundle 补丁：insert 本插件（id: sasayaki-pet）及默认配置
package.json             @local/dsh-sasayaki-pet；dsh.bundle.patch 指向 cordis.patch.yml
lib/
  translator.mjs         文本清洗 cleanReplyText / parseResult / SYSTEM_PROMPT / HTTP 兜底翻译
  pet-client.mjs         拉起与控制桌宠（127.0.0.1:8790），退出时带走自己拉起的桌宠
presets/deepseek/model3.json   给 DeepSeek-chan 模型用的自建 model3.json（Idle + 表情 + WebMotion 动作组）
scripts/setup-pet.mjs   一次性准备脚本：装依赖、拉前端库/读音模型/WebMotion
pet/                    桌宠本体源码（Electron 窗口 + 页面）
  main.js preload.cjs pet.html pet.js pet.css mousewatch.ps1 package.json package-lock.json
```

**仓库不包含（体积大或禁止再分发，由脚本/你本地提供）**：

| 目录 | 内容 | 说明 |
|---|---|---|
| `pet/node_modules/` | Electron 38 + ws | `setup-pet.mjs` 自动 `npm install` |
| `pet/vendor/` | PixiJS、pixi-live2d-display、chibi-runtime、live2dcubismcore | `setup-pet.mjs` 自动拉取（Cubism Core 从 Live2D 官方下载） |
| `pet/models/chibi-yomi/`、`pet/models/deepseek/WebMotion/` | 读音模型、6 个过渡动作 | `setup-pet.mjs` 自动下载 |
| `pet/models/deepseek/`（其余） | DeepSeek-chan（大肥鱼）模型 | **模型作者禁止二次分发**，请从 [YJackie-Li/DeepSeek-chan](https://github.com/YJackie-Li/DeepSeek-chan) 获取后本地放置 |
| `pet/models/sasayaki/` | 852話 sasayaki 耳语声线（gguf） | 从 [BOOTH「852話 sasayaki 耳语声线」](https://booth.pm/ja/items/9443157)（`chibi-tts-sasayaki-oneesan` 配布包）获取后本地放置 |

## 安装

```powershell
# 1) 获取代码（放到任意目录，例如 E:\Apps\dsh-sasayaki-pet）
git clone https://github.com/Rorypond-account/asmr-deepseek-chan.git E:\Apps\dsh-sasayaki-pet
cd E:\Apps\dsh-sasayaki-pet

# 2) 装依赖 + 拉前端库 / 读音模型 / WebMotion；结束后会列出还缺哪些模型文件
node scripts/setup-pet.mjs

# 3) 按脚本提示，把 DeepSeek-chan 模型与 sasayaki 声线放到 pet/models/... 对应位置
#    · 模型：https://github.com/YJackie-Li/DeepSeek-chan （遵守原作者「使用须知」，不要二次分发模型文件；
#      presets/deepseek/model3.json 已由脚本复制为 pet/models/deepseek/model3.json）
#    · 声线：https://booth.pm/ja/items/9443157 （下载 chibi-tts-sasayaki-oneesan 配布包，取 sasayaki 的 int8 gguf）
```

**把插件接入 DSH**（`~/.dsh/profiles/desktop/`，路径按你的安装为准）：

1. 在 `~/.dsh/profiles/desktop/package.json` 的 `dependencies` 加：
   ```json
   "@local/dsh-sasayaki-pet": "link:E:/Apps/dsh-sasayaki-pet"
   ```
   并在 `dsh.profile.bundles` 数组里加入 `"@local/dsh-sasayaki-pet"`。
2. 让 `node_modules/@local/dsh-sasayaki-pet` 指向插件目录（Windows 可用目录联接）：
   ```powershell
   New-Item -ItemType Junction -Path "$HOME\.dsh\profiles\desktop\node_modules\@local\dsh-sasayaki-pet" -Target E:\Apps\dsh-sasayaki-pet
   ```
   （或直接 `npm install` 让包管理器建链接。）
3. **重启 DSH**。启动时插件会自动把桌宠拉起来（已有运行中的实例则复用）。

**卸载**：从 `package.json` 去掉依赖与 bundle 条目、删除该 Junction，重启 DSH。

## 配置（`cordis.patch.yml` 的 `config:`，改完重启 DSH）

| 键 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | **总开关**：`false` = 插件完全停用（不启动桌宠、不翻译、不朗读） |
| `showPet` | `true` | **画面开关**：`false` = 关 Live2D（桌宠窗口隐藏，语音照常） |
| `autoSpeak` | `true` | **语音开关**：`false` = 关语音（不朗读；自动回复会被跳过，手动调用仍可发声） |
| `maxChars` | `0` | `0` = 全文；`>0` 只念前 N 字 |
| `debounceMs` | `1200` | 等回复稳定的毫秒数（`turn/end` 会立即提交） |
| `useLlm` | `true` | 优先用 DSH 自己的模型（`ctx.llm`，沿用本会话 provider/model 且选最低推理档） |
| `translator.endpoints` | `8080`、`8869` | 仅回退时用的 OpenAI 兼容端点，按序探测 `/models` |
| `translator.model` / `apiKey` / `timeoutMs` | 空 / 空 / `60000` | 回退时的模型、密钥、超时 |

## 工作方式

1. `apply(ctx, config)` 注册 `ctx.on("session/event", ...)`；启动时 `ensurePet()` 拉起桌宠。
2. `request/header` 事件 → 记下该会话的 `provider/model`（也尝试 `session.requestHeader()?.config`）。
3. `assistant/message`：带工具调用/非文本块视为中间步骤跳过；纯文本最终回复 1.2s 防抖，`turn/end` 立即提交。
4. 翻译：`cleanReplyText` → `ctx.llm.prepareCall({provider, model, maxTokens})`（`reasoning.efforts[0]` 最低档）→ `call.stream(...)` 收集 `text-delta` → `parseResult` 得 `{ja, emotion, action}`；失败回退 HTTP 端点。
5. `POST 127.0.0.1:8790/api/speak` → 桌宠页面内 WASM 本地合成耳语、左右耳交替播放、表情/动作/口型联动。
6. 翻译/端点都不可用时静默跳过（只写日志），不影响 DSH 正常使用。

## 桌宠窗口操作

- **移动**：按住顶部「⋮⋮ 拖动」条（任何缩放都可用）或未放大时直接拖角色；**改大小**：拖四边/四角。
- **缩放**：滚轮以指针为中心 1–5×，双击复位；**记住**缩放与位置。
- **悬停底部控制条**：第一行 表情徽章、语速 0.70–1.30、「字幕」开关、「穿透」开关、**「语音」开关**（点击关/开语音，立即静音并丢弃后续朗读）、**「画面」开关**（点击关 Live2D：隐藏窗口并停止渲染，语音照常；之后朗读不会把窗口弹出）、⏹ 停止；第二行 透明度 10%–100%。
- **点击**：点桌面任意处 → 看过去；点桌宠 → 随机表情 + 耳朵快速抖动 + 停朗读（正在说话时）。
- **右键菜单**：停止说话 / 关闭·打开语音 / 关闭·显示 Live2D / **全部关闭（画面+语音）** / 鼠标穿透 / 退出桌宠。

### 开关与快捷键

| 功能 | 全局热键（首选 → 被占用时依次回退） | 本机实测生效 | 其他入口 |
|---|---|---|---|
| **关 Live2D（隐藏画面）/ 恢复** | `Ctrl+Alt+H` → `Ctrl+Alt+Shift+H` → `Ctrl+Alt+J` → `Ctrl+Shift+F10` | `Ctrl+Alt+H` | 控制条「画面」按钮；右键菜单；`POST /api/hide` / `/api/show`；配置 `showPet:false` |
| **关语音（静音）/ 恢复** | `Ctrl+Alt+M` → `Ctrl+Alt+Shift+M` → `Ctrl+Alt+K` → `Ctrl+Alt+F10` | `Ctrl+Alt+Shift+M`（`Ctrl+Alt+M` 被别的程序占用） | 控制条「语音」按钮；右键菜单；`POST /api/mute {"muted":true|false}`；配置 `autoSpeak:false` |
| **鼠标穿透 / 恢复** | `Ctrl+Alt+P` → `Ctrl+Alt+Shift+P` → `Ctrl+Alt+O` → `Ctrl+Shift+F9` | `Ctrl+Alt+Shift+P`（`Ctrl+Alt+P` 被占用） | 控制条「穿透」按钮；右键菜单；`POST /api/clickthrough` |
| **全部关闭（画面+语音）** | —（先按上述热键恢复画面，再开语音） | — | 右键菜单「全部关闭」；`POST /api/alloff`；配置 `enabled:false` |

- 实际生效的热键可在 `GET /api/ping` 的 `showHotkey / muteHotkey / clickThroughHotkey` 以及右键菜单里看到（热键被别的软件占用时会自动换候选）。
- 开关状态持久存在 `state.json`（`muted` / `hidden`），重启桌宠保持；静音时插件发来的自动朗读会被丢弃（`/api/speak` 返回 `accepted:false`），只关画面时朗读照常出声但不会把窗口弹出来。
- 桌宠隐藏（只关画面）后窗口看不到，**恢复靠热键 `Ctrl+Alt+H`**（或用插件工具/接口 `/api/show`）。

## 日志与排障

- 插件日志：`%USERPROFILE%\.dsh\sasayaki-pet-data\logs\plugin.log`（`spoke {jaChars,emotion,action,ms,source,model}` / `skip: translator unavailable` / `dsh llm translate unavailable/failed, fallback http` / `llm translate error ...`）。
- 桌宠日志：`%APPDATA%\sasayaki-pet-dsh\pet.log`（DSH 拉起时用独立档案目录，窗口状态 `state.json` 也在这里，不会和别的启动方式共用缩放/位置记忆）。
- **运行目录**：从 GitHub/npm 安装后插件文件在 DSH profile 目录（`~/.dsh/profiles/...`）里，DSH 会把该目录标成 Low 完整性沙盒——从那里直接跑 Electron 的鼠标监听子进程读不到全局点击（“点桌面看过去”失效）。所以首次启动时插件会把 `pet/` 镜像到非沙盒目录 `%LOCALAPPDATA%\asmr-deepseek-chan\pet` 并从那里启动（日志 `mirroring pet out of DSH profile`）；模型/依赖更新后自动重新镜像。
- 端口：桌宠控制/页面 `127.0.0.1:8790`（同一时间只能跑一个桌宠实例）。
- 常见问题：
  - **没声音**：看插件日志——`skip: translator unavailable` 说明翻译没拿到（检查 DSH 模型/路由是否正常，或配置回退端点）；`cannot get property "llm" without inject` 说明插件 `inject` 声明缺失（本仓库已含 `inject = ["llm"]`）。
  - **日志写 `dsh llm translate unavailable/failed, fallback http`**：DSH 的 `ctx.llm` 调用失败，回退端点也没启动 → 检查 DSH 版本是否提供 `ctx.llm` / 模型是否可用。
  - **启动超时**：`pet/node_modules/electron/dist/electron.exe` 是否存在（重跑 `node scripts/setup-pet.mjs`）；或 8790 被其他程序占用。
  - **窗口出现在屏幕外/想重置**：关掉桌宠后删除 `%APPDATA%\sasayaki-pet-dsh\state.json` 再启动。
- 临时停用（配置，改完重启 DSH）：`autoSpeak: false` 关语音（仍显示桌宠）；`showPet: false` 关 Live2D（隐藏窗口，语音照常）；`enabled: false` 全关（不启动桌宠、不翻译、不朗读）。桌宠界面上的「语音」「画面」「全部关闭」按钮/热键无需重启即可随时切换。

## 隐私与网络

- 插件只读取 DSH 通过 cordis `session/event` 推给它的回复事件，不读写 DSH 会话文件、不截屏、不监听键盘。
- 翻译默认走 DSH 自身的模型服务（`ctx.llm`）；回退 HTTP 端点完全由你配置。
- 桌宠页面与资源全部本地加载（`127.0.0.1:8790`）；**没有**任何遥测/上报。
- 全局鼠标点击监听（`pet/mousewatch.ps1`）只读取左键按下瞬间的鼠标坐标用于“看向鼠标方向”，不记录、不上传。

## 来源与许可

本仓库**代码**以 MIT 许可发布（见 `LICENSE`），仅覆盖插件与桌宠源码。以下第三方资源各自保留其许可，**不随本仓库分发**：

- **角色**：DeepSeek-chan（大肥鱼）Live2D 模型 —— 原画/拆分：神宫凉子；Live2D 建模：霓虹猫_NeonNeko；神宫凉子免费配布模型（社区镜像：[YJackie-Li/DeepSeek-chan](https://github.com/YJackie-Li/DeepSeek-chan)）。仅供个人使用，**禁止二次分发/转售模型文件**，公开使用请署名；详见模型内「使用须知」。
- **声音**：852話「sasayaki」耳语声线（[BOOTH 配布页](https://booth.pm/ja/items/9443157)，`chibi-tts-sasayaki-oneesan` 配布包，含 `sasayaki` 模型；**训练语音来自 hakoniwa 本人**）。许可：模型权重与基础代码 **Apache-2.0**（基础模型 simulacra-inc/chibi-tts，Apache-2.0；教师模型 Aratako/Irodori-TTS / Semantic-DACVAE-Japanese-32dim，MIT）；**个人·商用可，署名任意**；禁止公序良俗违规用途、冒充特定人物、诽谤中伤。运行时 [simulacra-inc/chibi-runtime](https://github.com/simulacra-inc/chibi-runtime)；读音模型 [simulacra-inc/chibi-yomi](https://huggingface.co/simulacra-inc/chibi-yomi)。
- **渲染**：[PixiJS](https://pixijs.com/) 6.5.10（MIT）、[pixi-live2d-display](https://github.com/guansss/pixi-live2d-display) 0.4.0（MIT）、Live2D Cubism Core 5.1（Live2D 专有许可，脚本从官方地址下载原文件）。
- **过渡动作**：`WebMotion/*.motion3.json` 来自 [wsk-builds/deepseek-chan](https://github.com/wsk-builds/deepseek-chan)（仅脚本按需拉取）。
- **思路参考**：[AIRI](https://github.com/moeru-ai/airi)（动作组 + 情绪/动作标签驱动的做法）。
- 插件名「asmr大肥鱼」；本项目与上述原作者/公司无隶属关系。
