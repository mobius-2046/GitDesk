# GitDesk

一个专注于「稳定、不卡死」的桌面 Git 客户端（类 SourceTree），基于 **Electron + TypeScript + React** 构建。

GitDesk 把 Git 相关的所有工作放在独立的 `utilityProcess` 后台进程中执行，渲染进程只负责界面；写操作按仓库串行、可取消，后台进程崩溃会自动拉起并恢复已打开的仓库。目标是从架构上规避同类客户端常见的界面冻结与整体崩溃。

> 当前版本：**0.8.0**。Windows 上已完成构建、单元/集成测试（86 条）、Playwright E2E（16 条，含行级暂存、冲突解决、Stash、多仓库标签页、重启恢复标签页、Git 命令速查、交互式变基与未暂存更改还原 / 未跟踪文件删除）与性能基准；0.1.0 已实测 NSIS 向导可完成安装（默认安装到 `%LOCALAPPDATA%\Programs\GitDesk`），安装后的应用、便携版与 `win-unpacked/GitDesk.exe` 均可正常启动（默认沙箱开启）；0.8.0 验证了打包产出与 `win-unpacked/GitDesk.exe` 无参数启动。安装包未签名，首次运行可能触发 SmartScreen 提示；macOS 仅提供打包配置，未在 macOS 实机生成产物。

## 界面预览

![GitDesk 主界面：多仓库标签、提交历史与 diff](docs/assets/screenshot-overview.png)

![在 diff 中勾选单行并暂存](docs/assets/screenshot-changes.png)

![Stash 管理](docs/assets/screenshot-stash.png)

![交互式变基计划](docs/assets/screenshot-rebase.png)

![Git 命令速查](docs/assets/screenshot-cheatsheet.png)

![演示 GIF：多仓库标签、行级暂存、历史、交互式变基、Stash 与 Git 命令速查](docs/assets/gitdesk-demo.gif)

> 截图与 GIF 来自真实应用，由 `pnpm --filter @gitdesk/desktop capture:demo` 录制；演示数据由 `apps/desktop/scripts/capture-demo.mjs` 在 `.e2e-tmp` 中临时生成。

---

## 下载

最新 Windows 安装包与便携版见 [GitHub Releases](https://github.com/mobius-2046/GitDesk/releases/latest)。历史版本的 Release 说明与附件保留在 Releases 页面；当前所有产物未签名，首次运行可能看到 SmartScreen 提示（见「代码签名现状」）。

---

## 功能

- **仓库与标签页**：同时打开多个本地仓库，以标签页切换（「+」或文件菜单“打开仓库…”新增，× 或中键关闭，重复打开同一仓库会聚焦已有标签）；每个标签独立保留导航、选择、diff 与提交草稿，后台标签通过同一后台进程继续监听并刷新（标签上显示未提交更改数）；最近仓库列表持久化（`userData/recents.json`，最多 12 条）、手动刷新；打开过的仓库标签与活动标签保存在应用本地存储中，重启后按原顺序恢复，已不存在或不再是 Git 仓库的路径会被跳过并在错误条中汇总提示。
- **变更**：基于 `git status --porcelain=v2 -z` 的解析（含重命名、未跟踪、冲突文件）；文件级暂存 / 取消暂存 / 全部暂存；未暂存条目可「还原」已跟踪文件的未暂存修改（已暂存内容保留）或「删除」未跟踪文件 / 目录（操作前确认，不可撤销）；提交与 amend；统一 diff 查看（行号、增删着色、重命名提示、二进制占位、超长提示）；用系统默认程序打开文件。
- **行级 / hunk 暂存**：在未暂存或已暂存的文本 diff 中，可勾选整个 hunk 或单个改动行；顶部操作条「暂存所选行」/「取消暂存所选行」只把选中改动应用到暂存区或从暂存区移除，其余改动保持不变。需要与生成 diff 时一致的内容指纹（差异变化后会拒绝并提示刷新）；仅支持普通文本文件的修改，二进制、超大/截断 diff、新建/删除/重命名/权限变更、符号链接与子模块仍使用整文件暂存。
- **冲突解决**：merge / rebase / cherry-pick / revert 冲突在“更改”页单独分组；冲突面板按 Ours / Theirs / 共同祖先 / 标记着色；支持采用 Ours、采用 Theirs（整文件，先确认）、保留双方（基于共同祖先的 union 合并，仅文本且两侧都存在时可用）、外部编辑后标记为已解决；顶部横幅显示未解决冲突数并提供「继续 / 中止」操作（仍有冲突时禁用继续）。
- **Stash**：“Stash” 页签可保存当前修改（可填写说明，可选包含未跟踪文件），列出 `stash@{n}` 的说明、创建分支与时间；每项支持应用（保留条目）、弹出（成功后移除）与删除（先确认）。没有可暂存修改或仓库处于进行中操作时拒绝创建。应用 / 弹出产生冲突时保留 Stash，并在页内提示前往“更改”页按冲突解决流程处理。
- **Git 命令速查**：欢迎页“Git 命令速查”、工具栏“Git 速查”、文件菜单“Git 命令速查”或 `Ctrl+/` 打开；内置 42 条常用命令，分为基础与状态、暂存与提交、分支与合并、远程协作、Stash、撤销与排错六类；支持关键字搜索、分类筛选、一键复制并提示“已复制”，按 `Esc` 或点击遮罩关闭。
- **历史**：提交图（lane 布局，绘制分叉/合并连线）、每页 500 条的分页加载（引擎缓存上限 5000 条）、引用标签（HEAD / 本地分支 / 远程分支 / tag）、提交详情与单文件 diff。
- **交互式变基**：在提交详情中点击「交互式变基…」打开计划，对从所选提交到 `HEAD` 的连续提交重排、改写提交信息（reword）、压缩（squash）、fixup 或丢弃（drop）；首个保留提交不能是 squash/fixup，且至少保留一个提交。仅支持线性单亲历史，合并提交、进行中的操作或没有可重放提交时按钮禁用。变基遇到冲突时进入常规冲突解决流程，解决后由顶部横幅继续或中止。
- **分支**：本地分支列表、切换、新建并切换、删除（非强制；未合并分支由 git 拒绝，错误显示在错误条中）。
- **远程**：Fetch（`--all --prune`）、Pull（工具栏可选仅快进 / 合并 / 变基三种方式，分别对应 `--ff-only` / `--no-rebase --no-edit` / `--rebase`；默认变基，选择一次后作为全局偏好保留到后续标签页与应用重启）、Push（无 upstream 时确认后 `-u origin <branch>`）；进度实时显示，可取消。
- **自动刷新**：监听工作区（300ms 防抖，写操作进行期间暂停），并保留手动刷新；深浅色随系统；中文界面。

### 不在 MVP 范围内

子模块与 worktree 管理、Git LFS 界面、内置凭据输入、force push、自动更新、代码签名与公证（当前没有签名证书，见下方「代码签名现状」）、自定义应用图标（目前为 Electron 默认图标）。Linux 未提供构建脚本。

---

## 架构

```
┌────────────────────────────────────┐
│ Renderer — React + Zustand         │  只做渲染与交互
└───────────────┬────────────────────┘
                │ window.gitdesk.invoke / onEvent（contextBridge）
┌───────────────▼────────────────────┐
│ Main — Electron 主进程             │  窗口、单实例、菜单、最近仓库、对话框
└───────────────┬────────────────────┘
                │ message 通道（请求 / 响应 / 事件）
┌───────────────▼────────────────────┐
│ Worker — utilityProcess            │  薄桥接：把消息交给 @gitdesk/git-core
└───────────────┬────────────────────┘
                │ spawn（参数数组，不经过 shell）
┌───────────────▼────────────────────┐
│ 系统 git CLI（>= 2.30）            │
└────────────────────────────────────┘
```

- **`packages/git-core`** 不依赖 Electron 或 React，是可独立复用的 Git 引擎：请求 / 响应加事件回调，没有界面与传输层假设。Worker 只是它的一个适配器（`apps/desktop/src/worker/index.ts`），后续也可以被 DSH 插件或其他宿主直接调用。
- **主进程** 负责窗口、菜单、系统对话框、最近仓库，以及托管 Worker（崩溃后按退避策略自动重启；重启后重新打开所有已打开标签页对应的仓库，并通知界面刷新）。
- **渲染进程** 启用 `contextIsolation` 与 `sandbox`，禁用 `nodeIntegration`，只通过 preload 暴露的 `window.gitdesk` 通信。

### 目录结构

```
gitdesk/
├─ apps/desktop/
│  ├─ src/main/          Electron 主进程（窗口、单实例、菜单、最近仓库、worker 托管）
│  ├─ src/preload/       contextBridge 暴露 window.gitdesk
│  ├─ src/worker/        utilityProcess 入口（IPC ⇄ git-core）
│  ├─ src/renderer/      React + Zustand 界面
│  ├─ src/shared/        IPC 共享类型
│  ├─ tests/e2e/         Playwright Electron 端到端测试
│  ├─ electron-builder.yml
│  └─ electron.vite.config.ts
├─ packages/git-core/
│  ├─ src/               engine / gitProcess / parsers / graphLayout / watcher / repoState
│  ├─ tests/             72 个单元与集成测试
│  └─ bench/             基准仓库生成、性能基准、内存 soak
├─ docs/assets/          README 截图与演示 GIF（capture-demo.mjs 生成）
├─ scripts/check-core-deps.mjs   校验 git-core 不引用 Electron / React
└─ pnpm-workspace.yaml
```

---

## 环境要求

- **Node.js** >= 20（开发环境为 Node 26.4）
- **pnpm** 11.x（`pnpm-workspace.yaml` 使用 pnpm 11 的 `allowBuilds` 放行 electron 等安装脚本；旧版 pnpm 可能不识别该字段）
- **git** >= 2.30（使用系统安装的版本；可用环境变量 `GITDESK_GIT` 指定可执行文件路径）
- **系统**：Windows 10+ x64，或 macOS（x64 / arm64；仅配置，未实机验证）

可选环境变量：

| 变量 | 作用 |
|---|---|
| `GITDESK_GIT` | 指定 git 可执行文件（默认 `git`，从 PATH 查找） |
| `GITDESK_USER_DATA` | 覆盖 Electron `userData` 目录（E2E 测试用来隔离配置；便携部署时也可用） |

---

## 快速开始

```powershell
cd gitdesk
pnpm install
pnpm dev
```

`pnpm install` 会下载 Electron 二进制。网络受限时可先设置镜像：

```powershell
$env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
pnpm install
```

如果 `pnpm install` 成功但 `apps/desktop/node_modules/electron/dist/electron.exe`（macOS 为 `Electron.app`）不存在，说明 Electron 的安装脚本没有完成，可手动执行：

```powershell
cd apps/desktop
node node_modules/electron/install.js
```

若该脚本因网络失败，可手动下载对应平台的 `electron-v<version>-<platform>-<arch>.zip` 解压到 `node_modules/electron/dist`，并把可执行文件名写入 `node_modules/electron/path.txt`（Windows 为 `electron.exe`）。

---

## 常用命令

在 `gitdesk/` 目录（workspace 根）执行：

| 命令 | 作用 |
|---|---|
| `pnpm dev` | 构建 git-core 并以开发模式启动 Electron（electron-vite） |
| `pnpm build` | 构建所有 workspace 包（git-core 的 `dist/` 与 desktop 的 `out/`） |
| `pnpm typecheck` | 对所有包做 TypeScript 严格类型检查 |
| `pnpm test` | git-core 全部单元/集成测试 + 校验 git-core 不依赖 Electron/React |
| `pnpm test:unit` | 仅单元测试 |
| `pnpm test:integration` | 仅集成测试（真实 git 仓库、bare remote、文件监听） |
| `pnpm test:e2e` | 构建 desktop 后用 Playwright 驱动 Electron 跑端到端测试（16 条） |
| `pnpm --filter @gitdesk/desktop capture:demo` | 生成 README 截图与演示 GIF（需已构建 desktop 与本机 ffmpeg） |
| `pnpm bench` | 20k 提交 / 5k 文件基准仓库上的性能基准（首次会先生成仓库，约 16 秒） |
| `pnpm soak` | 10 分钟内存 soak（`GITDESK_SOAK_MS` 可改时长），超阈值返回非零 |
| `pnpm package:win` | 构建 Windows NSIS 安装包与 portable 包到 `apps/desktop/release/` |
| `pnpm package:mac` | 构建 macOS DMG（需在 macOS 上执行） |

E2E 测试会通过 `GITDESK_USER_DATA` 使用工作区内的 `.e2e-tmp/` 作为隔离的 userData 目录，并在启动参数中加 `--no-sandbox`：如果仓库位于带 Low 完整性标签的目录（例如某些沙箱工作区），Electron 进程会被 Windows 以低完整性运行，沙箱子进程在创建窗口前就会失败（0x80000003）。该参数仅用于测试兜底；发布版在普通目录中保持默认沙箱，见「故障排查」。

> **完整性标签提示（Windows）**：带 Low 完整性标签的目录（例如某些沙箱工作区）会让其中的 exe 继承 Low 标签，Windows 随后以低完整性运行这些进程：Electron 在创建窗口前崩溃（退出码 2147483651，即 0x80000003），NSIS 安装器无法写入 `%LOCALAPPDATA%` 并弹出「GitDesk 无法关闭」。把文件复制到普通目录，或执行 `icacls <目录> /setintegritylevel (OI)(CI)Medium /T` 即可；`pnpm package:win` 结束时会自动对 `release/` 做该修复（`apps/desktop/scripts/relabel-release.mjs`）。

---

## 测试与性能

### 测试

- `packages/git-core/tests`：**86 个测试**（32 个单元 + 54 个集成），覆盖 porcelain v2 / log / diff / 分支解析、lane 图布局、真实仓库的暂存与提交、amend、分页、取消、Unborn 仓库、分支创建/切换/删除、bare remote 的 push/fetch/pull（含仅快进、合并与变基三种拉取方式）、目录监听等；冲突部分覆盖 merge 的 Ours/Theirs/双方 union/手动标记已解决与继续、合并中止、add/add 无 base 冲突、rebase 与 cherry-pick 的冲突解决与继续、二进制拒绝自动合并、越界路径与未知解决方式拒绝、无进行中操作时的继续/中止报错；Stash 部分覆盖自定义说明与包含未跟踪文件、默认说明与分支解析、应用/弹出/删除、无效索引、无修改拒绝、应用冲突保留条目并可继续解决、覆盖本地修改时失败且不改工作区；行级/hunk 暂存部分覆盖正向暂存补丁构造、反向取消暂存补丁构造、拒绝上下文行/重复选择/不支持的 diff 类型，以及真实仓库中选择单行与整块 hunk 暂存、取消暂存选中行、指纹过期拒绝且不改索引、路径与选择参数预校验；交互式变基部分覆盖计划解析、重排 + reword、squash/fixup、drop 与根提交变基、空计划/首个 squash/空 reword/无效步骤/过期 head 预校验、冲突解决后继续与中止恢复；未暂存更改丢弃部分覆盖已跟踪文件还原且保留暂存内容、未跟踪文件与目录删除、仅暂存文件/越界路径/冲突文件拒绝。
- `apps/desktop/tests/e2e`：**16 条 E2E**：
  1. 打开最近仓库 → 查看 diff → 暂存并提交 → amend → 重启后仓库标签与拉取偏好仍在（8.9s）
  2. 新建并切换分支 → 提交 → 删除未合并分支被拒绝 → 删除已合并分支成功（12.5s）
  3. 杀掉 git worker 进程 → 自动重启并恢复仓库 → 继续提交成功（6.5s）
  4. 合并冲突中采用 Ours → 冲突分组与横幅刷新 → 继续合并生成合并提交（5.9s）
  5. 合并冲突中从横幅中止合并并恢复工作区（4.6s）
  6. 只暂存 hunk 内的一行新增 → 打开已暂存 diff 取消该行暂存 → 索引恢复（5.7s）
  7. 只暂存第二个 hunk → 再取消暂存整个 hunk → 索引恢复（5.7s）
  8. Stash 页保存（含未跟踪文件）→ 弹出恢复并移除 → 再保存 → 应用保留条目 → 确认删除（7.7s）
  9. 应用 Stash 产生冲突 → Stash 页提示冲突 → 前往更改页采用 Ours 解决（5.6s）
  10. 打开两个仓库为标签页 → 后台标签监听并显示更改数 → 各标签保留独立导航与提交草稿 → 重复打开聚焦已有标签 → 关闭标签后回落并回到欢迎页（5.5s）
  11. 关闭并重新启动应用 → 恢复上次打开的两个仓库标签与活动标签 → 切换活动标签后再次重启仍聚焦上次标签 → 关闭全部标签后会话清空（7.9s）
  12. 从欢迎页或工具栏打开 Git 命令速查 → 搜索与分类筛选 → 复制命令 → Esc 关闭并用 Ctrl+/ 重新打开（3.6s）
  13. 历史中打开交互式变基 → 改写提交信息并上移提交 → 开始变基后校验提交顺序与历史列表（7.2s）
  14. 重排产生冲突 → 更改页采用 Ours 解决 → 顶部继续变基 → 校验提交顺序、文件内容与干净工作区（9.1s）
  15. 未暂存文件行「还原」→ 校验工作区恢复为已暂存内容且暂存内容保留（3.6s）
  16. 未暂存文件行「删除」未跟踪文件 → 取消确认不删除 → 确认后文件与列表条目消失（3.5s）

### 性能基准（本机实测）

基准仓库：20,000 次提交、5,000 个文件、50 个已修改文件、100 个未跟踪文件。

| 指标 | 预算 | 实测 |
|---|---|---|
| openRepo（冷启动，含 `git --version`） | 300 ms | **69.4 ms** |
| getStatus | 400 ms | **102.9 ms** |
| getLog 首页 500 条 | 300 ms | **160.3 ms** |
| getLog 下一页 500 条 | 300 ms | **181.3 ms** |
| getDiff 单文件 | 200 ms | **77.9 ms** |
| 首次交互（open + status + log） | 1000 ms | **371.9 ms** |

（预算以本机 `bench.ts` 的断言为准；不同机器会有差异。）

性能上做的关键取舍：

- `openRepo` 只调用一次 `rev-parse`（同时取 bare、顶层目录、git 目录），`git --version` 结果按可执行文件缓存。
- `getLog` 在常见路径下直接从 `.git` 读取 HEAD（loose ref / packed-refs / commondir），省去每页一次 git 进程；日志使用 `--date-order` 保证 lane 图连续，分页用 `--skip` + 引擎侧缓存。
- `getDiff` 不再先调用整树 `getStatus`，只在 diff 为空时用一次 `ls-files --error-unmatch` 判断未跟踪文件。
- 未跟踪文件的 diff 由核心在本地合成（`git diff` 不显示未跟踪文件）。
- diff 解析在核心侧限行（5000 行）限字节（1MB），超出时返回截断标记而不是拖垮界面。

若要验证内存稳定性：`pnpm soak` 默认循环 10 分钟（每秒采样堆与 RSS，比较首尾 10% 均值；堆增长超过 64MB 或 RSS 增长超过 256MB 时失败）。可用 `GITDESK_SOAK_MS=20000 pnpm soak` 做短时冒烟。

---

## git-core 接口

`packages/git-core` 的唯一入口是 `createEngine`：

```ts
import { createEngine } from '@gitdesk/git-core';

const engine = createEngine({
  gitPath: 'git', // 可选；默认读取 GITDESK_GIT 或 'git'
  onEvent: (event) => {
    // { type: 'operation', event: { opId, repoId, kind, phase, progress? } }
    // { type: 'repo-changed', repoId, hint: 'status' | 'all' }
  },
});

const repo = await engine.handle('openRepo', { path: 'C:/work/demo' });
const status = await engine.handle('getStatus', { repoId: repo.path });
// dispose 时关闭所有监听与未完成的操作
engine.dispose();
```

`repoId` 即仓库根目录的绝对路径。请求参数与返回值均为 JSON 可序列化对象。

### 方法一览

| 类别 | 方法（参数） |
|---|---|
| 仓库 | `openRepo({ path })`、`closeRepo({ repoId })`、`refresh({ repoId })` |
| 读取 | `getStatus({ repoId })`、`getLog({ repoId, cursor?, limit? })`、`getDiff({ repoId, path, staged? })`、`getCommit({ repoId, hash })`、`getCommitDiff({ repoId, hash, path })`、`getRebasePlan({ repoId, from })`、`listBranches({ repoId })`、`listStashes({ repoId })`、`getConflict({ repoId, path })` |
| 写操作 | `stage({ repoId, paths })`、`unstage({ repoId, paths })`、`discard({ repoId, path })`、`stageHunks({ repoId, path, selections, fingerprint })`、`unstageHunks({ repoId, path, selections, fingerprint })`、`commit({ repoId, message, amend? })`、`startRebase({ repoId, from, head, steps })`、`checkout({ repoId, branch })`、`createBranch({ repoId, name, checkout? })`、`deleteBranch({ repoId, name })`、`fetch({ repoId })`、`pull({ repoId, mode: 'ff-only' \| 'merge' \| 'rebase' })`（省略 mode 时为 ff-only；界面默认 rebase）、`push({ repoId, setUpstream? })`、`createStash({ repoId, message?, includeUntracked? })`、`applyStash({ repoId, index })`、`popStash({ repoId, index })`、`dropStash({ repoId, index })`、`resolveConflict({ repoId, path, resolution: 'ours' \| 'theirs' \| 'both' \| 'mark-resolved' })`、`continueOperation({ repoId })`、`abortOperation({ repoId })` |
| 控制 | `cancel({ opId })` |

- 写操作按仓库串行执行，**立即**返回 `{ opId }`；结果通过 `operation` 事件给出：`start → progress* → done | error | cancelled`。`progress` 包含百分比（能解析时）和一行原始文本（来自 git 的 `--progress` 输出）；失败事件带 `error` 与 `stderrTail`。
- `getLog` 返回 `{ commits, nextCursor, hasMore }`：每项包含提交信息、`refs`（解析后的标签）以及该提交对应的一行 `graph`（`lane` 与 `links`，渲染器据此绘制图连线）。`cursor` 是不透明字符串，传回上一页的 `nextCursor` 即可取下一页；`hasMore` 为 `false` 时结束。
- `getStatus` 返回当前分支/HEAD、detached、upstream、ahead/behind、合并/rebase 进行中状态（`operationInProgress`）与文件列表。
- `getConflict` 返回 `ConflictInfo`：`{ path, conflicted, operation?, exists, binary, tooLarge, hasBase, hasOurs, hasTheirs, content }`（`content` 为工作区文本，去掉了末尾换行；二进制/缺失文件为空；超过 1MB 或 5000 行时截断并置 `tooLarge`）。`resolveConflict` 的 `both` 用 `git merge-file --union -p` 合并三份暂存内容，要求两侧都存在且为普通文本文件，否则报错；`continueOperation` 在仍有未解决冲突时拒绝；`abortOperation` 恢复到操作开始前的工作区与索引。
- `listStashes` 返回 `StashEntry[]`：`{ index, ref, hash, branch?, message, date }`，按 `stash@{0}` 最新在前；`message` 对自定义说明取原文，对 git 默认说明去掉分支前缀并记为 `WIP: ...`。`createStash` 等价于 `git stash push [-m message] [--include-untracked]`，无本地修改或仓库处于 merge / rebase / cherry-pick / revert 进行中时拒绝；`applyStash` / `popStash` 产生冲突时仍视为操作完成并保留冲突现场（pop 冲突时 Stash 不删除）；`dropStash` 等价于 `git stash drop`；`index` 必须为非负整数。
- `getDiff` 返回的 `DiffResult` 带 `fingerprint`（原始 diff 输出的 SHA-256）；`stageHunks` / `unstageHunks` 参数为 `{ repoId, path, selections, fingerprint }`，`selections` 为 `{ hunk, lines? }` 数组（均从 0 开始：`hunk` 对应 `hunks` 下标，`lines` 对应 `hunk.lines` 下标且只能选 add/del 行；省略 `lines` 表示整个 hunk）。引擎重新读取同一 diff 并校验指纹，按选择构造仅包含选中改动的补丁文件，执行 `git apply --cached --recount --whitespace=nowarn`（取消暂存时再加 `--reverse`）；差异变化会拒绝且不改索引，二进制、过大/截断、新建/删除/重命名/权限变更、符号链接与子模块不支持按行暂存。
- `discard({ repoId, path })` 只处理未暂存条目：已跟踪文件执行 `git restore --worktree -- <path>`（工作区还原为暂存区内容，已暂存更改保留），未跟踪文件 / 目录执行 `git clean -f -d -- <path>` 删除；冲突文件、没有未暂存更改的文件和越界路径会被拒绝。该操作不修改暂存区，且不可撤销。
- `getRebasePlan({ repoId, from })` 返回 `{ from, base, head, commits }`，`commits` 从 `from` 到 `head` 按旧到新排列（每项含 `hash`、作者、日期、`subject` 与完整 `message`）；`startRebase({ repoId, from, head, steps })` 的 `steps` 为 `{ hash, action: 'pick' | 'reword' | 'squash' | 'fixup' | 'drop', message? }`，按新顺序给出；`reword` 必须提供非空 `message`。引擎在启动 git 前校验 `head` 仍是当前 `HEAD`、范围仅含单亲提交、步骤覆盖计划且首个保留提交不可为 `squash`/`fixup`、至少保留一个提交。变基冲突时操作以错误事件结束并保留 rebase 状态，按常规冲突解决后由 `continueOperation` 继续或 `abortOperation` 中止。
- 路径参数一律相对仓库根目录，核心内部使用 `--` 分隔并拒绝越界路径做本地文件读取。
- 引擎不会抑制 `index.lock` 等 git 错误，也不会自动删除锁文件；失败信息原样上送。

---

## 稳定性与安全设计

- **进程隔离**：渲染进程崩溃不会影响主进程与 worker；worker 崩溃由主进程按指数退避（最长 8 秒）重启，并重新打开之前已打开的仓库；客户端收到 `worker-restarted` 后重新拉取状态。
- **可取消**：取消时在 Windows 上使用 `taskkill /PID <pid> /T /F`，在 POSIX 上先向进程组发 `SIGTERM`、超时后 `SIGKILL`；排队中的操作在开始前检查取消标记。
- **不阻塞 UI**：所有 git 调用都是异步子进程；读取命令有 60 秒超时；操作日志通过 `readOnly` 运行时的环境变量 `GIT_OPTIONAL_LOCKS=0` 避免刷新索引锁。
- **参数安全**：所有 git 调用用参数数组传递（不经过 shell）；分支名先经 `git check-ref-format --branch` 校验；提交信息通过 `-m` 传入，不做 shell 拼接。
- **自动刷新**：`fs.watch(root, { recursive: true })` 300ms 防抖；路径位于 `.git` 下时发送 `hint: 'all'`，否则 `hint: 'status'`；写操作进行期间暂停派发，完成后主动发送 `all`。监听不可用（平台不支持或权限问题）时静默降级为手动/操作后刷新。
- **安全边界**：渲染进程不开 Node 集成，preload 仅暴露 `invoke` 与 `onEvent`；主进程只接受字符串方法名与对象参数，并按预定义方法分发（不会执行任意命令）；外部编辑器打开走 `shell.openPath`。
- **凭据**：不收集、不保存任何凭据；需要认证时由系统 git 的 credential helper 或 SSH agent 处理（终端提示被 `GIT_TERMINAL_PROMPT=0` 禁用，以便失败而不是挂起）。

---

## 已知限制与行为约定

- 只支持**非裸仓库**（打开裸仓库会报错）；支持尚无提交的仓库（空历史 + 未跟踪文件，可直接首次提交）。
- 仓库路径可以是仓库的子目录，打开时会解析到顶层目录；最近仓库记录的是顶层路径。
- 多仓库标签页中，各仓库的状态、写操作队列与目录监听相互独立；关闭标签会取消该仓库进行中的写操作（有操作时会先确认）并释放后台上下文；应用重启后会恢复上次打开的仓库标签与活动标签（仅保存仓库路径、顺序与活动标签；diff 选择、提交草稿、滚动位置等界面状态不恢复，仓库内容会重新读取）。
- 处于 **merge / rebase / cherry-pick / revert 进行中** 时提交、分支和远程操作被阻止；“更改”页单独列出冲突文件，可在冲突面板采用 Ours / Theirs、保留双方或外部编辑后标记已解决；横幅提供继续 / 中止操作（仍有冲突时禁用继续）。二进制或超大冲突不能自动保留双方，需选择一侧或手动处理后标记已解决。其它写操作若被 git 拒绝，会把原始错误展示出来。
- Stash 页签在 merge / rebase / cherry-pick / revert 进行中禁止创建；应用 / 弹出 Stash 遇到的冲突只存在于未合并索引中（不会进入 merge / rebase 状态），因此不显示继续 / 中止横幅，需在“更改”页解决冲突；应用（apply）不会移除条目，弹出（pop）仅在成功应用后移除，冲突时 Stash 保留。
- 行级 / hunk 暂存支持普通文本文件的修改（见上文）；新建、删除、重命名、权限变更、二进制、超大 diff、符号链接与子模块仍需整文件暂存。差异在预览后发生变化时，所选改动会被拒绝并要求刷新。
- 超长 diff（5000 行 / 1MB）会被截断并提示；二进制文件显示占位提示。
- 交互式变基仅支持从所选提交到 `HEAD` 的线性单亲历史，不支持合并提交、autosquash、edit/exec 等高级动作；`squash` / `fixup` 后的提交信息取合并前第一条提交的说明，暂不提供单独编辑合并消息的界面。
- 不支持强制删除分支、强制推送、reflog 浏览与标签管理。
- 删除未合并分支时，git 返回非零退出码，界面在错误条中显示（含 stderr 末尾）；这是预期行为。
- 应用没有配置自定义图标；Windows 发布产物未签名。

---

## 打包

```powershell
pnpm package:win   # Windows：release/GitDesk-Setup-0.8.0.exe + release/GitDesk-Portable-0.8.0.exe
pnpm package:mac   # macOS：release/GitDesk-0.8.0-mac-<arch>.dmg（需在 macOS 上运行）
```

配置见 `apps/desktop/electron-builder.yml`：

- `electronDist: node_modules/electron/dist`：直接打包 `electron` 依赖已经下载到本地的发行目录，跳过 electron-builder 的二次下载。
- `pnpm-workspace.yaml` 中的 `overrides: app-builder-lib>@electron/get: 3.1.0`：electron-builder 26.18.0 用到了 `ElectronDownloadCacheMode`（`@electron/get` 3.1.0 才导出），但其声明的范围 `^3.0.0` 让锁文件曾解析到 3.0.0，打包时报 `Cannot read properties of undefined (reading 'ReadWrite')`；升级到 3.1.0 后解决。
- `files` 只包含构建产物 `out/**` 与 `package.json`，应用以 asar 打包；`npmRebuild: false`。
- macOS 本地未签名构建可在 yml 中取消注释 `identity: null`；未签名应用首次打开可能被 Gatekeeper 拦截，需要签名的发布流程不在 MVP 内。
- `package:win` 的最后一步执行 `apps/desktop/scripts/relabel-release.mjs`：在 Windows 上对 `release/` 递归设置 Medium 完整性标签（非 Windows 平台直接跳过），防止从沙箱工作区继承的 Low 标签导致安装包/可执行文件无法运行。
- `package:win` / `package:mac` 随后执行 `apps/desktop/scripts/copy-release-readme.mjs`，把面向使用者的 `apps/desktop/RELEASE_README.md` 复制为 `release/README.md`（使用说明 + 版本变更记录）。该文件在源码仓库中被跟踪，`release/` 本身不入库。
- **本地只保留最新版本**：发布新版本后，`apps/desktop/release/` 中只保留当前版本的 `GitDesk-Setup-*.exe`、`GitDesk-Portable-*.exe` 及其 `.blockmap`，旧版本安装包从本地删除；GitHub 上的旧版本 Release 与附件保留，不删除。

Windows 实测（2026-12，Windows 10.0.26300.0）：`pnpm package:win` 成功产出 `release/GitDesk-Setup-0.8.0.exe`（约 116 MB，未签名）与 `release/GitDesk-Portable-0.8.0.exe`（约 105 MB），`release/win-unpacked/GitDesk.exe` 在普通（Medium 完整性）目录下无参数启动成功并保持默认沙箱开启。0.1.0 时期已在同环境验证 NSIS 向导完成安装（默认安装到 `%LOCALAPPDATA%\Programs\GitDesk`）、安装后的 `GitDesk.exe` 与便携版可正常启动；0.8.0 未重复执行安装向导。macOS 产物未在本次开发环境中生成。位于 Low 完整性标签目录中的产物会被 Windows 以低完整性执行，见「故障排查」。

---

## 故障排查

| 现象 | 处理 |
|---|---|
| 打开仓库提示「需要 git 2.30 或更高版本」或找不到 git | 安装 git 并确保在 PATH 中，或设置 `GITDESK_GIT` 指向可执行文件 |
| 提示「该文件夹不是 Git 仓库」 | 确认选择的是工作区目录（或其子目录），而不是父目录；裸仓库不支持 |
| 写操作失败且 stderr 含 `index.lock` | 另一个 git 进程正在运行或上次异常退出；确认没有其它 git 进程后再决定是否手工删除 `.git/index.lock`（应用不会自动删除） |
| fetch / push 认证失败或卡住 | 终端提示已禁用；配置 credential helper 或 SSH agent / 密钥 |
| pull 提示无法快进 | 在工具栏把拉取方式切到「合并」或「变基」，或先手工 rebase/合并；变基遇到本地未提交改动时会报错并保留现场，冲突则进入冲突解决流程（在“更改”页解决后由横幅继续或中止） |
| 打包时下载 NSIS / 7zip 等工具超时（GitHub 不可达） | 先设置环境变量 `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`，再运行 `pnpm package:win` |
| Electron 启动即退出、无任何日志（退出码 2147483651 / 0x80000003） | 运行 `icacls <exe>`，若显示 `Mandatory Label\Low`，说明文件继承自 Low 完整性目录：复制到普通目录，或执行 `icacls <目录> /setintegritylevel (OI)(CI)Medium /T`。发布包默认不需要 `--no-sandbox` |
| NSIS 安装过程中提示「GitDesk 无法关闭，请手动关闭它」且安装目录没有生成 | 同上：安装包继承了 Low 完整性标签，无法写入 `%LOCALAPPDATA%\Programs`；对安装包所在目录做 Medium 标签修复后重试 |
| 双击安装包提示「Windows 已保护你的电脑」 | 安装包未签名（无证书），选择「更多信息 → 仍要运行」即可 |
| 最近仓库丢失 | 位于 Electron userData 目录的 `recents.json`；设置了 `GITDESK_USER_DATA` 时位于该目录 |
| E2E 报权限错误（0x5） | 测试把临时 userData 放在工作区 `.e2e-tmp/` 下；确保该目录可写（已在 `.gitignore` 中忽略） |

---

## 代码签名现状

当前所有 Windows 发布产物均未签名，首次运行时 Windows 可能显示 SmartScreen 提示（选择“更多信息 → 仍要运行”）。

GitDesk 曾于 2026-12 向 SignPath Foundation 申请开源项目的免费代码签名。申请未获批准，反馈原因是项目尚缺少足够的公开可见度与第三方采用证据（例如 stars、forks、贡献者、外部文章与社区讨论）。因此 GitDesk 目前不是 SignPath Foundation 项目，也没有任何已声明的签名证书；后续如获得代码签名能力，会在 Release 说明与本项目中明确标注。

使用反馈、贡献与公开讨论有助于项目积累可见度；隐私说明见 [PRIVACY.md](PRIVACY.md)。

## 许可

本项目基于 [Apache License 2.0](LICENSE) 开源。版权所有 2026 GitDesk contributors。
