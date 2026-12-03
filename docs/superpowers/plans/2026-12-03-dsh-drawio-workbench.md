# DSH 工作台「AI 绘图」实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付一个 DSH Desktop 工作台插件 `dsh-drawio-workbench`：用户在会话里用自然语言描述，DSH 助手直接产出 draw.io XML 并画到工作台面板的实时画布上，用户可手改、助手再改。

**Architecture:** 宿主进程持有一份按会话编号的画布仓库（版本号 + 当前 XML），助手工具写仓库，面板轮询仓库并用 draw.io embed 协议驱动 iframe；浏览器通过 autosave 把真实画布回传仓库，成为内容权威。`10.73.2.11:8020` 只提供 draw.io 编辑器本体，不参与数据。

**Tech Stack:** Node ≥ 20（实测 v24.11.1）、ESM、`node:test`、Cordis 插件（`@deepseek-ai/dsh-tools` 的 `defineTool`）、React 19（客户端 `React.createElement`，无 JSX、无构建步骤）、`@next-ai-drawio/mcp-server@^0.4.15`（Apache-2.0，绘图引擎）。

**Spec:** `docs/superpowers/specs/2026-12-03-dsh-drawio-workbench-design.md`（已提交于分支 `claude/dsh-drawio-workbench-spec`）

## Global Constraints

这些约束适用于每一个任务，不再逐条重复：

- 插件源码目录：`C:\Users\Administrator\Desktop\bisheng-xx\workbenches\dsh-drawio-workbench\`
- **插件源码不在 `bisheng-desktop` 仓库内，已单独 `git init`**（分支 `claude/dsh-drawio-workbench`）。每个任务结束时在该目录提交一次，提交信息用中文说明改动。
- 每个任务的检查点是「`package.json` 版本号 +1」与「`npm pack` 产出新的 `.tgz`」（产物落在 `workbenches\` 下，不进 git）。`bisheng-desktop` 仓库只提交文档。
- 运行时依赖：`@deepseek-ai/schemastery@3.18.5`、`@next-ai-drawio/mcp-server@^0.4.15`
- peer 依赖：`@deepseek-ai/cordis@>=4.0.2 <5`、`@deepseek-ai/dsh-client-connection@>=0.2.0-rc.2 <0.3.0-0`、`@deepseek-ai/dsh-tools@^0.2.0-rc.2`
- 宿主 peer 不写进 `dependencies`；`@deepseek-ai/*` 由宿主 fallback 提供
- 深路径 import 上游：`@next-ai-drawio/mcp-server/dist/<file>.js`（该包无 `exports` 字段，子路径可直接解析；**不要 import 包根**，包根会启动 MCP server）
- **上游引擎需要 DOM 垫片**：调用任何 `dist/*.js` 的绘图函数前必须先执行 `installDomPolyfill()`（`@next-ai-drawio/mcp-server/dist/dom.js`），否则 `DOMParser is not defined`。已在 2026-12-03 用 0.4.15 实测确认。
- 上游引擎的返回形状（0.4.15 实测确认）：`prepareNewDiagram` → `{ok:true, xml, fixes[], notes[], laid[]}` | `{ok:false, error}`；`editDiagram` → `{ok:true, xml, applied, fixes[], unchanged[], notes[]}` | `{ok:false, errors[], pageError}`；`getDiagramGuide` / `getShapeLibrary` → `{ok:true, text}` | `{ok:false, error}`。`getShapeLibrary` 不传目录参数即可命中包内 `dist/shape-libraries`。
- 工具 `output.render(args, value)` **必须返回内容块数组**，返回裸字符串会让框架在 `content.some is not a function` 上崩溃
- `ctx.connection.fetch.register` 的 GET 路由 `requestBody` 必须是 `'buffered'`（`'none'` 会让客户端连接桥返回空 400）
- 本机接口前缀固定为 `/api/drawio-workbench/`，不得占用其他插件的路径
- 会话 id 必须匹配 `^[A-Za-z0-9_-]{1,64}$`；XML 上限 8 MB
- 客户端入口 `client.js` 必须是**单文件**，只能用 `require` 取共享基线，不得 import 其它文件；所有常量从 `/api/drawio-workbench/config` 取
- 工作台身份固定 `https://github.com/local-workbenches/dsh-drawio-workbench`（沿用本机既有工作台的占位身份，不得捏造真实仓库）
- 注册参数固定 `customFrame: true` + `headerLayout: 'compact'`
- **不得自行重启 DSH Desktop / Harness**，重启由用户手动完成
- 客户端代码改动也需要重启才生效（`/plugins/…&rev=<hash>` 的 rev 只在重启时变）

### 对 spec 的一处偏离（已同步回 spec）

spec §6.4 原写「`dsh_drawio_screenshot` 回传图片内容块」。实测本机 harness 的图片块是 `{type:'image', attachment: ImageAttachmentRef}`（`dsh-llm/lib/types/types.d.ts:61`），需要部署级 attachment 服务，Profile 里没有可注入的 `attachments` 服务；而把 PNG base64 塞进上下文会消耗数万 token。

**改为**：`dsh_drawio_screenshot` 只返回文本报告（导出成功与否、字节数、结构统计），PNG 本身给**用户**看（面板预览 + 工具栏下载）；助手自查改用新增的 `dsh_drawio_inspect` 工具，返回从 XML 算出的结构报告（图形数、连线、标签、包围盒、重叠）。功能目标（助手能自查、用户能看到图）都达成，代价是助手看不到像素。

### 已在本机验证过的部分（2026-12-03）

以下代码在临时目录里按本计划的写法实际跑过，`node --test` 全绿，执行者不必重新怀疑其正确性：

| 模块 | 验证方式 | 结果 |
| --- | --- | --- |
| `lib/canvas-store.js` | 11 个单元测试 | 全绿 |
| `lib/drawio-protocol.js` + `lib/canvas-routes.js` | 9 个单元测试（含 8 MB 上限、过期版本丢弃、非法会话 id） | 全绿 |
| `lib/drawio-inspect.js` 的算法 | 对上游 `prepareNewDiagram` 的真实输出与手写 mxfile 跑过 | 图形/连线/标签/包围盒/重叠均与预期一致 |
| 上游引擎行为 | 直接调用 `prepareNewDiagram` / `editDiagram` / `getDiagramGuide` / `getShapeLibrary` | 返回形状与本计划写的一致；`getShapeLibrary` 无需传目录 |

`lib/drawio-engine.js`、`lib/drawio-tools.js`、`client.js` 尚未实跑（依赖宿主环境），执行时按各自的测试步骤验证。

---

## 文件结构

| 文件 | 职责 |
| --- | --- |
| `package.json` | npm 包 + DSH 插件声明（`dsh.bundle.patch`、`dsh.client.*`） |
| `cordis.patch.yml` | 把宿主入口插入插件树 |
| `index.js` | 宿主入口：读配置、组装仓库/引擎/工具/路由、注册系统提示 |
| `lib/canvas-store.js` | 纯逻辑：按会话的画布版本与内容、过期回传丢弃、截图请求 |
| `lib/drawio-engine.js` | 上游引擎适配层：把 `prepareNewDiagram` / `editDiagram` / `getDiagramGuide` / `getShapeLibrary` 包成统一返回形状 |
| `lib/drawio-inspect.js` | 从 XML 算结构报告（图形、连线、标签、包围盒、重叠） |
| `lib/drawio-tools.js` | 助手的 7 个工具（`defineTool`）与工具描述文案 |
| `lib/drawio-protocol.js` | 编辑器 URL 拼装、空文档、draw.io `configure` 配置 |
| `lib/canvas-routes.js` | 本机接口的四个路由 |
| `client.js` | 客户端：工具栏、布局、draw.io iframe 驱动、轮询同步 |
| `test/*.test.js` | `node:test` 单元测试 |

`lib/drawio-protocol.js` 与 `lib/canvas-store.js` 等宿主侧模块**不会**被打进客户端；客户端从 `/api/drawio-workbench/config` 取 `editorUrl` / `emptyDocument` / `configure` / `pollIntervalMs`，避免两份常量。

---

### Task 1: 包骨架与画布仓库

**Files:**
- Create: `workbenches/dsh-drawio-workbench/package.json`
- Create: `workbenches/dsh-drawio-workbench/cordis.patch.yml`
- Create: `workbenches/dsh-drawio-workbench/lib/canvas-store.js`
- Test: `workbenches/dsh-drawio-workbench/test/canvas-store.test.js`

**Interfaces:**
- Consumes: 无
- Produces:
  - `isSessionId(value: unknown): boolean`
  - `createCanvasStore(options?: {now?: () => number, createNonce?: () => string, onChange?: (sessionId: string, item: {version, xml, appliedVersion}) => void, attachedTtlMs?: number}): CanvasStore`
  - `CanvasStore`：
    - `write(sessionId: string, xml: string): number` — 写入并递增版本，返回新版本号
    - `commit(sessionId: string, version: number, xml: string): {applied: boolean, version: number}` — 仅当 `version` 等于当前版本才接受
    - `restore(sessionId: string, xml: string): number` — 进程重启后从磁盘恢复画布，版本号从 1 起算、尚未被面板确认
    - `read(sessionId: string, since?: number): {version, appliedVersion, attached, xml?, screenshot?}`
    - `requestScreenshot(sessionId: string, format: string): {nonce: string, promise: Promise<string|null>}`
    - `resolveScreenshot(nonce: string, data: string): boolean`
    - `pendingScreenshot(sessionId: string): {nonce, format} | null`
    - `current(sessionId: string): {version, xml, appliedVersion, attached}`

- [ ] **Step 1: 建目录并写 `package.json`**

```bash
mkdir -p "C:/Users/Administrator/Desktop/bisheng-xx/workbenches/dsh-drawio-workbench/lib" "C:/Users/Administrator/Desktop/bisheng-xx/workbenches/dsh-drawio-workbench/test"
```

`package.json`：

```json
{
  "name": "dsh-drawio-workbench",
  "version": "0.1.0",
  "description": "AI 绘图工作台：用一句话让 DSH 助手画出 draw.io 图，可以在同一张画布上接着改。",
  "type": "module",
  "main": "./index.js",
  "exports": {
    ".": "./index.js",
    "./client": "./client.js",
    "./package.json": "./package.json",
    "./cordis.patch.yml": "./cordis.patch.yml"
  },
  "files": [
    "index.js",
    "client.js",
    "lib",
    "cordis.patch.yml",
    "README.md",
    "LICENSE"
  ],
  "repository": {
    "type": "git",
    "url": "https://github.com/local-workbenches/dsh-drawio-workbench"
  },
  "license": "MIT",
  "author": "呼总",
  "keywords": ["dsh-plugin", "workbench", "drawio"],
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },
    "client": { "platform": "web", "inject": ["dsh-desktop-workbenches"] }
  },
  "dependencies": {
    "@deepseek-ai/schemastery": "3.18.5",
    "@next-ai-drawio/mcp-server": "^0.4.15"
  },
  "peerDependencies": {
    "@deepseek-ai/cordis": ">=4.0.2 <5",
    "@deepseek-ai/dsh-client-connection": ">=0.2.0-rc.2 <0.3.0-0",
    "@deepseek-ai/dsh-tools": "^0.2.0-rc.2"
  },
  "scripts": {
    "test": "node --test \"test/**/*.test.js\""
  }
}
```

> `node --test test/`（带目录参数）在 Node 24 上会失败，必须用 glob 或直接 `node --test`。

- [ ] **Step 2: 写 `cordis.patch.yml` 与 `.gitignore`**

```yaml
- insert:
    - id: dsh-drawio-workbench
      name: dsh-drawio-workbench
      config:
        root: !!js dshHomePath('dsh-drawio-workbench')
```

`.gitignore`：

```
node_modules/
*.tgz
```

`package-lock.json` **要**提交（本地开发可复现）；`node_modules` 和 `.tgz` 不要提交。

- [ ] **Step 3: 写失败的测试 `test/canvas-store.test.js`**

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { createCanvasStore, isSessionId } from '../lib/canvas-store.js'

test('write 递增版本号并保存画布', () => {
  const store = createCanvasStore()
  assert.equal(store.write('s1', '<mxfile/>'), 1)
  assert.equal(store.write('s1', '<mxfile>2</mxfile>'), 2)
  assert.equal(store.current('s1').xml, '<mxfile>2</mxfile>')
  assert.equal(store.current('s1').version, 2)
})

test('commit 只接受当前版本的回传', () => {
  const store = createCanvasStore()
  store.write('s1', 'a')
  assert.deepEqual(store.commit('s1', 0, 'stale'), { applied: false, version: 1 })
  assert.equal(store.current('s1').xml, 'a')
  assert.deepEqual(store.commit('s1', 1, 'live'), { applied: true, version: 1 })
  assert.equal(store.current('s1').xml, 'live')
  assert.equal(store.current('s1').appliedVersion, 1)
})

test('read 在版本未变时不含 xml', () => {
  const store = createCanvasStore()
  store.write('s1', 'a')
  assert.equal(store.read('s1', 1).xml, undefined)
  assert.equal(store.read('s1', 0).xml, 'a')
  assert.equal(store.read('s1', 1).version, 1)
})

test('不同会话互不影响', () => {
  const store = createCanvasStore()
  store.write('s1', 'a')
  store.write('s2', 'b')
  assert.equal(store.read('s1').xml, 'a')
  assert.equal(store.read('s2').xml, 'b')
})

test('面板停止拉取后 attached 变回 false', () => {
  let clock = 1000
  const store = createCanvasStore({ now: () => clock })
  assert.equal(store.read('s1').attached, true)
  clock = 1500
  assert.equal(store.read('s1').attached, true)
  clock = 1500 + 60_000
  assert.equal(store.current('s1').attached, false)
})

test('会话 id 只接受字母数字下划线连字符', () => {
  assert.equal(isSessionId('abc-123_x'), true)
  assert.equal(isSessionId('../etc'), false)
  assert.equal(isSessionId(''), false)
  assert.equal(isSessionId('a'.repeat(65)), false)
})

test('截图请求只兑现一次', async () => {
  const store = createCanvasStore({ createNonce: () => 'n1' })
  const { nonce, promise } = store.requestScreenshot('s1', 'png')
  assert.equal(nonce, 'n1')
  assert.deepEqual(store.pendingScreenshot('s1'), { nonce: 'n1', format: 'png' })
  assert.equal(store.resolveScreenshot('n1', 'data'), true)
  assert.equal(await promise, 'data')
  assert.equal(store.resolveScreenshot('n1', 'again'), false)
  assert.equal(store.pendingScreenshot('s1'), null)
})

test('read 带出待兑现的截图请求', () => {
  const store = createCanvasStore({ createNonce: () => 'n2' })
  store.requestScreenshot('s1', 'png')
  assert.deepEqual(store.read('s1').screenshot, { nonce: 'n2', format: 'png' })
  assert.equal(store.read('s2').screenshot, undefined)
})

test('restore 恢复画布但不算已确认', () => {
  const store = createCanvasStore()
  assert.equal(store.restore('s1', '<mxfile/>'), 1)
  assert.equal(store.current('s1').xml, '<mxfile/>')
  assert.equal(store.current('s1').version, 1)
  assert.equal(store.current('s1').appliedVersion, 0)
})

test('onChange 在写入与回传后被调用', () => {
  const seen = []
  const store = createCanvasStore({ onChange: (sessionId, item) => seen.push([sessionId, item.version, item.xml]) })
  store.write('s1', 'a')
  store.commit('s1', 1, 'live')
  assert.deepEqual(seen, [['s1', 1, 'a'], ['s1', 1, 'live']])
})

test('onChange 抛错不影响画布', () => {
  const store = createCanvasStore({ onChange: () => { throw new Error('磁盘满了') } })
  assert.equal(store.write('s1', 'a'), 1)
  assert.equal(store.current('s1').xml, 'a')
})
```

- [ ] **Step 4: 运行测试确认失败**

Run: `cd "C:/Users/Administrator/Desktop/bisheng-xx/workbenches/dsh-drawio-workbench" && npm test`
Expected: FAIL — `Cannot find module '.../lib/canvas-store.js'`

- [ ] **Step 5: 写 `lib/canvas-store.js`**

```js
import { randomUUID } from 'node:crypto'

const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/

/** 会话 id 会拼进落盘路径，必须先收窄。 */
export function isSessionId(value) {
  return typeof value === 'string' && SESSION_ID.test(value)
}

/**
 * 按会话保存画布的版本与内容。
 * 版本号由宿主推进：助手写入时 +1，浏览器回传时必须带上它看到的版本，
 * 版本对不上的回传一律丢弃，用户手改与助手改因此不会互相覆盖。
 */
export function createCanvasStore({ now = () => Date.now(), createNonce = () => randomUUID(), onChange = null, attachedTtlMs = 10_000 } = {}) {
  const canvases = new Map()
  const shots = new Map()

  function entry(sessionId) {
    let item = canvases.get(sessionId)
    if (!item) {
      item = { version: 0, xml: '', appliedVersion: 0, lastSeenAt: 0, updatedAt: now() }
      canvases.set(sessionId, item)
    }
    return item
  }

  /** 面板在 attachedTtlMs 内拉取过，才算还连着。面板一关，助手就知道自己写给了空气。 */
  function isAttached(item) {
    return item.lastSeenAt > 0 && now() - item.lastSeenAt < attachedTtlMs
  }

  function changed(sessionId, item) {
    if (!onChange) return
    try {
      onChange(sessionId, { version: item.version, xml: item.xml, appliedVersion: item.appliedVersion })
    } catch { /* 落盘失败不该影响画布本身 */ }
  }

  function write(sessionId, xml) {
    const item = entry(sessionId)
    item.version += 1
    item.xml = xml
    item.updatedAt = now()
    changed(sessionId, item)
    return item.version
  }

  function commit(sessionId, version, xml) {
    const item = entry(sessionId)
    if (version !== item.version) return { applied: false, version: item.version }
    item.appliedVersion = version
    item.xml = xml
    item.updatedAt = now()
    changed(sessionId, item)
    return { applied: true, version: item.version }
  }

  function read(sessionId, since) {
    const item = entry(sessionId)
    item.lastSeenAt = now()
    const base = { version: item.version, appliedVersion: item.appliedVersion, attached: true }
    const shot = pendingScreenshot(sessionId)
    const withShot = shot ? { ...base, screenshot: shot } : base
    if (Number.isSafeInteger(since) && since >= item.version) return withShot
    return { ...withShot, xml: item.xml }
  }

  function restore(sessionId, xml) {
    const item = entry(sessionId)
    item.version = 1
    item.xml = xml
    item.appliedVersion = 0
    item.updatedAt = now()
    changed(sessionId, item)
    return item.version
  }

  function requestScreenshot(sessionId, format) {
    const nonce = createNonce()
    const promise = new Promise((resolve) => {
      shots.set(nonce, { sessionId, format, resolve })
    })
    return { nonce, promise }
  }

  function resolveScreenshot(nonce, data) {
    const request = shots.get(nonce)
    if (!request) return false
    shots.delete(nonce)
    request.resolve(data)
    return true
  }

  function pendingScreenshot(sessionId) {
    for (const request of shots.values()) {
      if (request.sessionId === sessionId) return { nonce: [...shots.keys()].find((key) => shots.get(key) === request), format: request.format }
    }
    return null
  }

  function current(sessionId) {
    const item = entry(sessionId)
    return { version: item.version, xml: item.xml, appliedVersion: item.appliedVersion, attached: isAttached(item) }
  }

  return { write, commit, restore, read, requestScreenshot, resolveScreenshot, pendingScreenshot, current }
}
```

- [ ] **Step 6: 运行测试确认通过**

Run: `cd "C:/Users/Administrator/Desktop/bisheng-xx/workbenches/dsh-drawio-workbench" && npm test`
Expected: PASS — 11 tests

- [ ] **Step 7: 安装依赖并做一次检查点打包**

```bash
cd "C:/Users/Administrator/Desktop/bisheng-xx/workbenches/dsh-drawio-workbench"
npm install
npm pack --pack-destination "C:/Users/Administrator/Desktop/bisheng-xx/workbenches"
```

Expected: `dsh-drawio-workbench-0.1.0.tgz` 出现在 `workbenches\` 下

---

### Task 2: 绘图引擎适配层

**Files:**
- Create: `workbenches/dsh-drawio-workbench/lib/drawio-engine.js`
- Test: `workbenches/dsh-drawio-workbench/test/drawio-engine.test.js`

**Interfaces:**
- Consumes: `@next-ai-drawio/mcp-server` 的 `dist/new-diagram.js`、`dist/edit-diagram.js`、`dist/shape-library.js`、`dist/diagram-types/index.js`
- Produces:
  - `createEngine(): DrawioEngine`
  - `DrawioEngine`：
    - `prepareDiagram(xml: string, type?: string): {ok: true, xml, fixes: string[], notes: string[], laid: string[]} | {ok: false, error: string}`
    - `editDiagram(xml: string, operations: object[]): {ok: true, xml, applied: number, fixes: string[], unchanged: string[], notes: string[]} | {ok: false, errors: string[], pageError: boolean}`
    - `guide(type: string): {ok: true, text: string} | {ok: false, error: string}`
    - `shapes(library: string): Promise<{ok: true, text: string} | {ok: false, error: string}>`
    - `typeList: string`
    - `libraryList: string`

- [ ] **Step 1: 写失败的测试 `test/drawio-engine.test.js`**

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { createEngine } from '../lib/drawio-engine.js'

const engine = createEngine()

test('prepareDiagram 把紧凑单元补成完整的 mxfile', () => {
  const result = engine.prepareDiagram('<mxCell id="2" value="开始" style="rounded=1;" x="40" y="40" w="120" h="60"/>')
  assert.equal(result.ok, true)
  assert.match(result.xml, /<mxfile/)
  assert.match(result.xml, /id="2"/)
  assert.match(result.xml, /开始/)
})

test('prepareDiagram 拒绝用了根单元 id 的输入', () => {
  const result = engine.prepareDiagram('<mxCell id="0" value="x" style="rounded=1;" x="0" y="0" w="10" h="10"/>')
  assert.equal(result.ok, false)
  assert.equal(typeof result.error, 'string')
  assert.ok(result.error.length > 0)
})

test('editDiagram 能加单元', () => {
  const prepared = engine.prepareDiagram('<mxCell id="2" value="A" style="rounded=1;" x="40" y="40" w="120" h="60"/>')
  assert.equal(prepared.ok, true)
  const edited = engine.editDiagram(prepared.xml, [
    { operation: 'add', cell_id: '3', new_xml: '<mxCell id="3" value="B" style="rounded=1;" x="240" y="40" w="120" h="60"/>' },
  ])
  assert.equal(edited.ok, true)
  assert.match(edited.xml, /id="3"/)
  assert.match(edited.xml, /B/)
})

test('editDiagram 能删单元', () => {
  const prepared = engine.prepareDiagram('<mxCell id="2" value="A" style="rounded=1;" x="40" y="40" w="120" h="60"/>')
  assert.equal(prepared.ok, true)
  const edited = engine.editDiagram(prepared.xml, [{ operation: 'delete', cell_id: '2' }])
  assert.equal(edited.ok, true)
  assert.doesNotMatch(edited.xml, /id="2"/)
})

test('guide 返回绘图指南或明确的错误', async () => {
  const hit = await engine.guide('sequence')
  assert.equal(hit.ok, true)
  assert.equal(typeof hit.text, 'string')
  const miss = await engine.guide('not-a-real-type')
  assert.equal(miss.ok, false)
  assert.equal(typeof miss.error, 'string')
})

test('shapes 返回形状库文档', async () => {
  const hit = await engine.shapes('flowchart')
  assert.equal(hit.ok, true)
  assert.match(hit.text, /flowchart/i)
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd "C:/Users/Administrator/Desktop/bisheng-xx/workbenches/dsh-drawio-workbench" && npm test`
Expected: FAIL — `Cannot find module '.../lib/drawio-engine.js'`

- [ ] **Step 3: 写 `lib/drawio-engine.js`**

```js
import { prepareNewDiagram } from '@next-ai-drawio/mcp-server/dist/new-diagram.js'
import { editDiagram } from '@next-ai-drawio/mcp-server/dist/edit-diagram.js'
import { getShapeLibrary, SHAPE_LIBRARY_LIST } from '@next-ai-drawio/mcp-server/dist/shape-library.js'
import { getDiagramGuide, DIAGRAM_TYPE_LIST } from '@next-ai-drawio/mcp-server/dist/diagram-types/index.js'
import { installDomPolyfill } from '@next-ai-drawio/mcp-server/dist/dom.js'

// 上游的 XML 工具用全局 DOMParser / XMLSerializer。
// 不装这个垫片，prepareNewDiagram 会抛 "DOMParser is not defined"。
installDomPolyfill()

/**
 * 上游 MCP server 的绘图引擎适配层。
 * 助手画的图与 next-ai-draw-io 应用里画的图走同一套规则，
 * 所以这里只做返回形状的统一，不重新实现任何 XML 处理。
 */
export function createEngine() {
  return {
    prepareDiagram(xml, type) {
      const result = prepareNewDiagram(String(xml ?? ''), {}, type)
      if (!result.ok) return { ok: false, error: result.error }
      return { ok: true, xml: result.xml, fixes: result.fixes, notes: result.notes, laid: result.laid }
    },
    editDiagram(xml, operations) {
      const result = editDiagram(String(xml ?? ''), Array.isArray(operations) ? operations : [], { page_index: 0 })
      if (!result.ok) return { ok: false, errors: result.errors, pageError: result.pageError }
      return {
        ok: true,
        xml: result.xml,
        applied: result.applied,
        fixes: result.fixes,
        unchanged: result.unchanged,
        notes: result.notes,
      }
    },
    guide(type) {
      const result = getDiagramGuide(String(type ?? ''), 'dsh_drawio_display', 'dsh_drawio_edit')
      return result.ok ? { ok: true, text: result.text } : { ok: false, error: result.error }
    },
    async shapes(library) {
      const result = await getShapeLibrary(String(library ?? ''))
      return result.ok ? { ok: true, text: result.text } : { ok: false, error: result.error }
    },
    typeList: DIAGRAM_TYPE_LIST,
    libraryList: SHAPE_LIBRARY_LIST,
  }
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cd "C:/Users/Administrator/Desktop/bisheng-xx/workbenches/dsh-drawio-workbench" && npm test`
Expected: PASS — 6 个新增测试通过

若测试报 `DOMParser is not defined`，说明 Step 3 的 `installDomPolyfill()` 没生效——检查它是否在模块顶层、`createEngine()` 之前执行。

若 `shapes('flowchart')` 报「missing from this installation」，说明 `getShapeLibrary` 没找到文档目录。改用显式目录：

```js
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
const require = createRequire(import.meta.url)
const LIBRARY_DIR = join(dirname(require.resolve('@next-ai-drawio/mcp-server/dist/shape-library.js')), 'shape-libraries')
// ...
const result = await getShapeLibrary(String(library ?? ''), LIBRARY_DIR)
```

- [ ] **Step 5: 版本号 +1 并打包**

把 `package.json` 的 `version` 改成 `0.1.1`，运行：

```bash
cd "C:/Users/Administrator/Desktop/bisheng-xx/workbenches/dsh-drawio-workbench"
npm pack --pack-destination "C:/Users/Administrator/Desktop/bisheng-xx/workbenches"
```

Expected: `dsh-drawio-workbench-0.1.1.tgz`

---

### Task 3: 结构自查

**Files:**
- Create: `workbenches/dsh-drawio-workbench/lib/drawio-inspect.js`
- Test: `workbenches/dsh-drawio-workbench/test/drawio-inspect.test.js`

**Interfaces:**
- Consumes: `@next-ai-drawio/mcp-server/dist/dom.js` 的 `installDomPolyfill`
- Produces:
  - `inspectDiagram(xml: string): {isCanvas: boolean, page: string, cells: number, shapes: number, edges: number, labels: string[], connections: string[], overlaps: string[][], bounds: {minX, minY, maxX, maxY} | null}`
    - 只统计第 1 页（引擎的编辑也是按 `page_index: 0` 做的）
    - `isCanvas` 用来区分「画布是空的」和「这份 XML 根本不是一张画布」
    - 包围盒与重叠用的是绝对坐标：子单元的坐标是相对父容器的，要叠上父容器的偏移

- [ ] **Step 1: 写失败的测试 `test/drawio-inspect.test.js`**

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectDiagram } from '../lib/drawio-inspect.js'

test('inspectDiagram 数出图形与连线', () => {
  const report = inspectDiagram(`<mxfile><diagram name="Page-1" id="p"><mxGraphModel><root>
    <mxCell id="0"/><mxCell id="1" parent="0"/>
    <mxCell id="2" value="开始" style="rounded=1;" vertex="1" parent="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry"/></mxCell>
    <mxCell id="3" value="结束" style="rounded=1;" vertex="1" parent="1"><mxGeometry x="240" y="40" width="120" height="60" as="geometry"/></mxCell>
    <mxCell id="4" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1" source="2" target="3"><mxGeometry relative="1" as="geometry"/></mxCell>
  </root></mxGraphModel></diagram></mxfile>`)
  assert.equal(report.cells, 3)
  assert.equal(report.shapes, 2)
  assert.equal(report.edges, 1)
  assert.deepEqual(report.connections, ['2->3'])
  assert.deepEqual(report.labels, ['2:开始', '3:结束'])
  assert.deepEqual(report.overlaps, [])
  assert.deepEqual(report.bounds, { minX: 40, minY: 40, maxX: 360, maxY: 100 })
})

test('inspectDiagram 报出互相压住的图形', () => {
  const report = inspectDiagram(`<mxfile><diagram name="Page-1" id="p"><mxGraphModel><root>
    <mxCell id="0"/><mxCell id="1" parent="0"/>
    <mxCell id="2" style="rounded=1;" vertex="1" parent="1"><mxGeometry x="0" y="0" width="100" height="100" as="geometry"/></mxCell>
    <mxCell id="3" style="rounded=1;" vertex="1" parent="1"><mxGeometry x="50" y="50" width="100" height="100" as="geometry"/></mxCell>
  </root></mxGraphModel></diagram></mxfile>`)
  assert.deepEqual(report.overlaps, [['2', '3']])
})

test('inspectDiagram 对空内容不抛错', () => {
  const report = inspectDiagram('')
  assert.equal(report.cells, 0)
  assert.equal(report.bounds, null)
})

test('inspectDiagram 解码标签里的 XML 实体', () => {
  const report = inspectDiagram(`<mxfile><diagram name="Page-1" id="p"><mxGraphModel><root>
    <mxCell id="0"/><mxCell id="1" parent="0"/>
    <mxCell id="2" value="&lt;div&gt;开始&lt;/div&gt;" style="rounded=1;" vertex="1" parent="1"><mxGeometry x="0" y="0" width="100" height="60" as="geometry"/></mxCell>
  </root></mxGraphModel></diagram></mxfile>`)
  assert.deepEqual(report.labels, ['2:开始'])
})

test('inspectDiagram 只看第一页', () => {
  const report = inspectDiagram(`<mxfile>
    <diagram name="Page-1" id="p1"><mxGraphModel><root>
      <mxCell id="0"/><mxCell id="1" parent="0"/>
      <mxCell id="2" value="A" style="rounded=1;" vertex="1" parent="1"><mxGeometry x="0" y="0" width="100" height="60" as="geometry"/></mxCell>
    </root></mxGraphModel></diagram>
    <diagram name="Page-2" id="p2"><mxGraphModel><root>
      <mxCell id="0"/><mxCell id="1" parent="0"/>
      <mxCell id="2" value="B" style="rounded=1;" vertex="1" parent="1"><mxGeometry x="0" y="0" width="100" height="60" as="geometry"/></mxCell>
    </root></mxGraphModel></diagram>
  </mxfile>`)
  assert.equal(report.cells, 1)
  assert.deepEqual(report.labels, ['2:A'])
})

test('inspectDiagram 不把没有几何信息的图形算成连线', () => {
  const report = inspectDiagram(`<mxfile><diagram name="Page-1" id="p"><mxGraphModel><root>
    <mxCell id="0"/><mxCell id="1" parent="0"/>
    <mxCell id="2" value="无几何" style="rounded=1;" vertex="1" parent="1"/>
    <mxCell id="3" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1" source="2" target="2"><mxGeometry relative="1" as="geometry"/></mxCell>
  </root></mxGraphModel></diagram></mxfile>`)
  assert.equal(report.cells, 2)
  assert.equal(report.shapes, 0)
  assert.equal(report.edges, 1)
})

test('inspectDiagram 把子单元的坐标叠上父容器的偏移', () => {
  const report = inspectDiagram(`<mxfile><diagram name="Page-1" id="p"><mxGraphModel><root>
    <mxCell id="0"/><mxCell id="1" parent="0"/>
    <mxCell id="2" value="容器" style="rounded=0;" vertex="1" parent="1"><mxGeometry x="100" y="100" width="300" height="200" as="geometry"/></mxCell>
    <mxCell id="3" value="子" style="rounded=1;" vertex="1" parent="2"><mxGeometry x="20" y="30" width="100" height="50" as="geometry"/></mxCell>
  </root></mxGraphModel></diagram></mxfile>`)
  assert.deepEqual(report.bounds, { minX: 100, minY: 100, maxX: 400, maxY: 300 })
  assert.deepEqual(report.overlaps, [])
})

test('inspectDiagram 分得清写坏的画布和空画布', () => {
  const broken = inspectDiagram('<mxfile><diagram><mxCell id=')
  assert.equal(broken.isCanvas, false)
  const blank = inspectDiagram('<mxfile><diagram name="Page-1"><mxGraphModel><root/></mxGraphModel></diagram></mxfile>')
  assert.equal(blank.isCanvas, true)
  assert.equal(blank.cells, 0)
})

test('inspectDiagram 在报告里带上页名', () => {
  const report = inspectDiagram(`<mxfile><diagram name="Page-1" id="p"><mxGraphModel><root>
    <mxCell id="0"/><mxCell id="1" parent="0"/>
  </root></mxGraphModel></diagram></mxfile>`)
  assert.equal(report.page, 'Page-1')
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd "C:/Users/Administrator/Desktop/bisheng-xx/workbenches/dsh-drawio-workbench" && npm test`
Expected: FAIL — `Cannot find module '.../lib/drawio-inspect.js'`

- [ ] **Step 3: 写 `lib/drawio-inspect.js`**

```js
import { installDomPolyfill } from '@next-ai-drawio/mcp-server/dist/dom.js'

const ROOT_IDS = new Set(['0', '1'])
const OVERLAP_TOLERANCE = 4

/**
 * linkedom 不解码属性里的 XML 实体：画布上引擎写的标签是
 * value="&lt;div&gt;开始&lt;/div&gt;"，不解码的话助手看到的是一串实体，
 * 去掉标签的正则也不会命中。&amp; 必须最后解，否则 &amp;lt; 会被解两次。
 * 数值实体那两个分支是防御性的：linkedom 自己会先解（解不出就变 U+FFFD），
 * 换成别的 DOM 实现时才会走到。
 */
function decodeEntities(text) {
  return String(text)
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/**
 * 从画布 XML 算出结构报告，供助手自查。
 * 助手看不到像素，只能靠这份报告和引擎给出的 notes 判断图画得对不对。
 */
export function inspectDiagram(xml) {
  installDomPolyfill()
  const empty = { isCanvas: false, page: '', cells: 0, shapes: 0, edges: 0, labels: [], connections: [], overlaps: [], bounds: null }
  const text = String(xml ?? '')
  if (!text.trim()) return empty
  let doc
  try {
    doc = new DOMParser().parseFromString(text, 'text/xml')
  } catch {
    return empty
  }
  // 只看第一页：引擎的编辑也是按 page_index 0 做的，多页混在一起会数出重复的 id
  // 和跨页的重叠。
  const diagram = doc.querySelector('diagram')
  const page = diagram || doc
  // 写坏的画布和空画布要分得开：空画布有完整的 mxGraphModel/root，写坏了就没有。
  // 助手得能看出「报告是空的」是因为画布空，还是因为画布本身坏了。
  const model = diagram ? diagram.querySelector('mxGraphModel') : doc.querySelector('mxGraphModel')
  const isCanvas = Boolean(model && model.querySelector('root'))
  const cells = []
  for (const node of page.querySelectorAll('mxCell')) {
    const id = node.getAttribute('id') || ''
    if (!id || ROOT_IDS.has(id)) continue
    const geometry = node.querySelector('mxGeometry')
    const isEdge = node.getAttribute('edge') === '1' || Boolean(node.getAttribute('source') || node.getAttribute('target'))
    cells.push({
      id,
      label: decodeEntities(node.getAttribute('value') || '').replace(/<[^>]*>/g, '').trim(),
      edge: isEdge,
      source: node.getAttribute('source') || '',
      target: node.getAttribute('target') || '',
      parent: node.getAttribute('parent') || '',
      x: geometry ? Number(geometry.getAttribute('x')) || 0 : 0,
      y: geometry ? Number(geometry.getAttribute('y')) || 0 : 0,
      w: geometry ? Number(geometry.getAttribute('width')) || 0 : 0,
      h: geometry ? Number(geometry.getAttribute('height')) || 0 : 0,
    })
  }
  const shapes = cells.filter((cell) => !cell.edge && cell.w > 0 && cell.h > 0)
  // 连线单独数：按「总数减图形数」算的话，没有几何信息的图形会被当成连线。
  const edges = cells.filter((cell) => cell.edge)
  // 子单元的坐标是相对父容器的，不叠上父容器的偏移就会算出错的包围盒和假重叠。
  const byId = new Map(cells.map((cell) => [cell.id, cell]))
  const placed = shapes.map((cell) => {
    let x = cell.x
    let y = cell.y
    let parentId = cell.parent
    const ancestors = new Set()
    const seen = new Set([cell.id])
    while (parentId && !ROOT_IDS.has(parentId) && !seen.has(parentId)) {
      seen.add(parentId)
      ancestors.add(parentId)
      const parent = byId.get(parentId)
      if (!parent) break
      x += parent.x
      y += parent.y
      parentId = parent.parent
    }
    return { ...cell, x, y, ancestors }
  })
  const overlaps = []
  for (let i = 0; i < placed.length; i += 1) {
    for (let j = i + 1; j < placed.length; j += 1) {
      const a = placed[i]
      const b = placed[j]
      // 容器和它自己的子单元本来就套在一起，不算重叠。
      if (a.ancestors.has(b.id) || b.ancestors.has(a.id)) continue
      const width = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
      const height = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
      if (width > OVERLAP_TOLERANCE && height > OVERLAP_TOLERANCE) overlaps.push([a.id, b.id])
    }
  }
  const bounds = placed.length
    ? placed.reduce((acc, shape) => ({
      minX: Math.min(acc.minX, shape.x),
      minY: Math.min(acc.minY, shape.y),
      maxX: Math.max(acc.maxX, shape.x + shape.w),
      maxY: Math.max(acc.maxY, shape.y + shape.h),
    }), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity })
    : null
  return {
    isCanvas,
    page: diagram ? (diagram.getAttribute('name') || '') : '',
    cells: cells.length,
    shapes: shapes.length,
    edges: edges.length,
    labels: cells.filter((cell) => cell.label).map((cell) => `${cell.id}:${cell.label}`),
    connections: edges.map((cell) => `${cell.source}->${cell.target}`),
    overlaps,
    bounds,
  }
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cd "C:/Users/Administrator/Desktop/bisheng-xx/workbenches/dsh-drawio-workbench" && npm test`
Expected: PASS — 9 个新增测试通过

- [ ] **Step 5: 版本号 +1 并打包**

`version` 改为 `0.1.3`，`npm pack --pack-destination "C:/Users/Administrator/Desktop/bisheng-xx/workbenches"`，产出 `dsh-drawio-workbench-0.1.3.tgz`

---

### Task 4: 助手的工具

**Files:**
- Create: `workbenches/dsh-drawio-workbench/lib/drawio-tools.js`
- Test: `workbenches/dsh-drawio-workbench/test/drawio-tools.test.js`

**Interfaces:**
- Consumes: `createCanvasStore()`（Task 1）、`createEngine()`（Task 2）、`inspectDiagram()`（Task 3）
- Produces:
  - `registerDrawioTools(ctx: object, deps: {store: CanvasStore, engine: DrawioEngine, config: object}): void`
  - `toolDescriptions(): {display: string, edit: string}` — 供系统提示复用
  - 工具名：`dsh_drawio_display`、`dsh_drawio_edit`、`dsh_drawio_get`、`dsh_drawio_inspect`、`dsh_drawio_screenshot`、`dsh_drawio_guide`、`dsh_drawio_shapes`
  - 输出 schema 的约定：`ok` 必须 required（成功与失败两条路径都返回它）；
    `notes` / `fixes` **不能** required —— 失败路径只返回 `{ ok: false, error }`，
    带上 required 会被工具输出校验判成 `missing required property` 直接抛错，
    失败信息反而送不到助手
  - 其它工具的输出 schema 也必须接受 `{ ok: false, error }`：工具测试直接调 `execute`，
    绕过了输出校验，所以要单独用 `validateJsonSchemaValue` 把失败路径对着编译后的
    `tool.output.schema` 验一遍
  - 助手写进来的画布也要守 8 MB 上限（和浏览器回传那条路径一致）：
    画布会按会话落盘，没有上限的话一张超大的图就能把 Profile 撑爆

- [ ] **Step 1: 写失败的测试 `test/drawio-tools.test.js`**

测试不启动 Cordis，直接测工具的 `execute`：

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { createCanvasStore } from '../lib/canvas-store.js'
import { createEngine } from '../lib/drawio-engine.js'
import { registerDrawioTools } from '../lib/drawio-tools.js'

function harness() {
  const registered = []
  const ctx = { tools: { register: (tool) => registered.push(tool) } }
  const store = createCanvasStore()
  const engine = createEngine()
  registerDrawioTools(ctx, { store, engine, config: { confirmTimeoutMs: 50 } })
  const byName = new Map(registered.map((tool) => [tool.name, tool]))
  return { registered, byName, store, engine }
}

const exec = (sessionId) => ({ agent: { session: { id: sessionId } } })

test('注册七个工具', () => {
  const { registered } = harness()
  assert.deepEqual(registered.map((tool) => tool.name).sort(), [
    'dsh_drawio_display',
    'dsh_drawio_edit',
    'dsh_drawio_get',
    'dsh_drawio_guide',
    'dsh_drawio_inspect',
    'dsh_drawio_screenshot',
    'dsh_drawio_shapes',
  ])
})

test('每个工具的输出 schema 都接受失败路径', () => {
  const { byName } = harness()
  for (const tool of byName.values()) {
    const errors = validateJsonSchemaValue(tool.output.schema, { ok: false, error: 'boom' }, 'value')
    assert.deepEqual(errors, [], `${tool.name} 不接受失败路径：${errors.join('；')}`)
  }
})

test('display 把图写进画布仓库', async () => {
  const { byName, store } = harness()
  const tool = byName.get('dsh_drawio_display')
  const result = await tool.execute(
    { xml: '<mxCell id="2" value="开始" style="rounded=1;" x="40" y="40" w="120" h="60"/>' },
    exec('s1'),
  )
  assert.equal(result.ok, true)
  assert.match(store.current('s1').xml, /<mxfile/)
  assert.equal(store.current('s1').version, 1)
})

test('display 遇到非法 XML 时不写入并把错误退回', async () => {
  const { byName, store } = harness()
  const tool = byName.get('dsh_drawio_display')
  const result = await tool.execute({ xml: '<mxCell id="0" value="x" x="0" y="0" w="10" h="10"/>' }, exec('s1'))
  assert.equal(result.ok, false)
  assert.equal(typeof result.error, 'string')
  assert.equal(store.current('s1').version, 0)
})

test('display 拒绝超过 8 MB 的画布', async () => {
  const { byName, store } = harness()
  const huge = `<mxCell id="2" value="${'x'.repeat(9 * 1024 * 1024)}" style="rounded=1;" x="40" y="40" w="120" h="60"/>`
  await assert.rejects(() => byName.get('dsh_drawio_display').execute({ xml: huge }, exec('s1')), /8 MB/)
  assert.equal(store.current('s1').version, 0)
})

test('display 没有活动会话时报错', async () => {
  const { byName } = harness()
  const tool = byName.get('dsh_drawio_display')
  await assert.rejects(() => tool.execute({ xml: '<mxCell id="2" x="0" y="0" w="10" h="10"/>' }, {}), /会话/)
})

test('edit 基于当前画布修改', async () => {
  const { byName, store } = harness()
  await byName.get('dsh_drawio_display').execute(
    { xml: '<mxCell id="2" value="A" style="rounded=1;" x="40" y="40" w="120" h="60"/>' },
    exec('s1'),
  )
  const result = await byName.get('dsh_drawio_edit').execute(
    { operations: [{ operation: 'add', cell_id: '3', new_xml: '<mxCell id="3" value="B" style="rounded=1;" x="240" y="40" w="120" h="60"/>' }] },
    exec('s1'),
  )
  assert.equal(result.ok, true)
  assert.match(store.current('s1').xml, /id="3"/)
})

test('edit 在画布为空时给出可操作的提示', async () => {
  const { byName } = harness()
  const result = await byName.get('dsh_drawio_edit').execute({ operations: [{ operation: 'delete', cell_id: '2' }] }, exec('s1'))
  assert.equal(result.ok, false)
  assert.equal(typeof result.error, 'string')
})

test('get 返回当前画布', async () => {
  const { byName } = harness()
  await byName.get('dsh_drawio_display').execute(
    { xml: '<mxCell id="2" value="A" style="rounded=1;" x="40" y="40" w="120" h="60"/>' },
    exec('s1'),
  )
  const result = await byName.get('dsh_drawio_get').execute({}, exec('s1'))
  assert.equal(result.ok, true)
  assert.match(result.xml, /id="2"/)
})

test('inspect 返回结构报告', async () => {
  const { byName } = harness()
  await byName.get('dsh_drawio_display').execute(
    { xml: '<mxCell id="2" value="A" style="rounded=1;" x="40" y="40" w="120" h="60"/>' },
    exec('s1'),
  )
  const result = await byName.get('dsh_drawio_inspect').execute({}, exec('s1'))
  assert.equal(result.ok, true)
  assert.equal(result.report.shapes, 1)
})

test('guide 与 shapes 返回文本', async () => {
  const { byName } = harness()
  const guide = await byName.get('dsh_drawio_guide').execute({ type: 'sequence' }, exec('s1'))
  assert.equal(guide.ok, true)
  const shapes = await byName.get('dsh_drawio_shapes').execute({ library: 'flowchart' }, exec('s1'))
  assert.equal(shapes.ok, true)
})

test('screenshot 在没有面板时如实说明', async () => {
  const { byName } = harness()
  const result = await byName.get('dsh_drawio_screenshot').execute({}, exec('s1'))
  assert.equal(result.ok, false)
  assert.match(result.error, /面板/)
})

test('render 返回内容块数组', () => {
  const { byName } = harness()
  const tool = byName.get('dsh_drawio_get')
  const blocks = tool.output.render({}, { ok: true, xml: '<mxfile/>' })
  assert.ok(Array.isArray(blocks))
  assert.equal(blocks[0].type, 'text')
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd "C:/Users/Administrator/Desktop/bisheng-xx/workbenches/dsh-drawio-workbench" && npm test`
Expected: FAIL — `Cannot find module '.../lib/drawio-tools.js'`

- [ ] **Step 3: 写 `lib/drawio-tools.js`（第一部分：描述文案与注册骨架）**

工具描述沿用上游 `lib/chat-tools.ts` 的规则原文，让助手产出的 XML 与 8020 应用里一致：

```js
import { defineTool } from '@deepseek-ai/dsh-tools'
import { STYLE_CLASS_EXAMPLE, SWIMLANE_EXAMPLE } from '@next-ai-drawio/mcp-server/dist/xml-examples.js'
import { inspectDiagram } from './drawio-inspect.js'

const DISPLAY_DESCRIPTION = `在画布上画一张 draw.io 图。只传 mxStyle 定义和 mxCell 元素——wrapper 标签和根单元由系统自动补上。

校验规则（违反会被拒绝）：
1. 只生成 mxStyle 定义和 mxCell 元素（自定义数据写在 <object> 包裹里），不要 <mxfile>、<mxGraphModel>、<root>
2. 不要写根单元（id="0" 或 id="1"），系统会自动加
3. 所有 mxCell 必须是兄弟节点，不能嵌套
4. 每个 mxCell 的 id 唯一，从 "2" 开始
5. parent 默认是 "1"，只有放在容器里的图形才写 parent="<容器 id>"
6. 特殊字符转义：&lt; &gt; &amp; &quot;

一个图形是一个自闭合的 mxCell，带 x、y、w、h；一条连线是带 source 和 target 的 mxCell（带 source 或 target 的永远是连线）。vertex="1"、edge="1"、parent="1" 和 mxGeometry 元素会自动补上。只有容器里的图形才写 parent，只有连线折点或边上的独立标签单元才写 mxGeometry：<mxCell id="9" value="yes" style="edgeLabel;" parent="<边 id>" connectable="0"><mxGeometry x="-0.5" relative="1" as="geometry"/></mxCell>。连线自己的文字直接写在 value 里。

示例（只生成这些，不要 wrapper）：
${SWIMLANE_EXAMPLE}

样式：多个单元共用的样式用 <mxStyle name="..." value="..."/> 在单元之前定义一次，之后像 CSS 类一样在 style 里写名字；后面的定义覆盖前面的。只给两个及以上单元共用的样式起名；名字不能和 draw.io 自带的样式重名（text, ellipse, rhombus, swimlane, label, image, blue, green, red, gray, yellow, orange, purple, pink）。html=1 和 whiteSpace=wrap 会自动加上，不要自己写。标签是 HTML：换行用 &lt;br&gt;，永远不要用 \\n；字面的 < 和 > 写成 &amp;lt; 和 &amp;gt;。
${STYLE_CLASS_EXAMPLE}

注意：
- AWS 架构图用 **AWS 2025 icons**
- 动画连线在 edge 样式里加 "flowAnimation=1"
- 画完用 dsh_drawio_inspect 检查结构，用 dsh_drawio_screenshot 确认画布已渲染
`

const EDIT_DESCRIPTION = `按 id 增删改画布上的单元。

操作：
- update：按 id 替换已有单元，给 cell_id 和完整的 new_xml
- add：新增单元，给 cell_id（新 id）和 new_xml
- delete：删除单元。级联自动进行：子单元和相关的连线（source/target 指向它）都会一起删掉。只给一个 cell_id

update / add 的 new_xml 是完整的 mxCell（自定义数据时是包在 <object> 里的），用紧凑写法（图形写 x、y、w、h，连线写 source 和 target）。它的 style 可以引用之前 display_diagram 定义过的命名样式；edit_diagram 自己不定义样式（不用写 mxStyle）。

⚠️ JSON 转义：new_xml 里的每一个 " 都必须写成 \\"

示例 - 加一个矩形：
{"operations": [{"operation": "add", "cell_id": "rect-1", "new_xml": "<mxCell id=\\"rect-1\\" value=\\"Hello\\" style=\\"rounded=1;\\" x=\\"100\\" y=\\"100\\" w=\\"120\\" h=\\"60\\"/>"}]}

示例 - 删掉一个容器（子单元和连线一起删）：
{"operations": [{"operation": "delete", "cell_id": "2"}]}
`
```

- [ ] **Step 4: 写 `lib/drawio-tools.js`（第二部分：注册实现）**

追加到同一个文件：

```js
function requireSession(exec) {
  const sessionId = exec?.agent?.session?.id
  if (!sessionId) throw new Error('当前没有活动会话，无法操作画布。')
  return sessionId
}

// 助手写进来的画布和浏览器回传的一样有上限：画布会按会话落盘，
// 没有上限的话一张超大的图就能把 Profile 撑爆。
const MAX_XML_BYTES = 8 * 1024 * 1024

function assertXmlSize(xml) {
  if (Buffer.byteLength(String(xml ?? ''), 'utf8') > MAX_XML_BYTES) {
    throw new Error('画布内容超过 8 MB 上限，请画小一点或分多张。')
  }
}

function textBlocks(value) {
  return [{ type: 'text', text: JSON.stringify(value) }]
}

/** 写入后等面板确认加载；没有面板连接就不等，如实说明。 */
async function waitForPanel(store, sessionId, version, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (store.current(sessionId).appliedVersion >= version) return true
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return false
}

export function toolDescriptions() {
  return { display: DISPLAY_DESCRIPTION, edit: EDIT_DESCRIPTION }
}

export function registerDrawioTools(ctx, { store, engine, config }) {
  const confirmTimeoutMs = Number(config?.confirmTimeoutMs ?? 5000)

  ctx.tools.register(defineTool({
    name: 'dsh_drawio_display',
    description: DISPLAY_DESCRIPTION,
    parameters: {
      xml: { type: 'string', required: true, description: '要画到画布上的 XML：只含 mxStyle 定义和 mxCell 元素。' },
      type: { type: 'string', description: '图类型，只在按 dsh_drawio_guide 的指南作画时填；指南里写了是哪种就填哪种，其它情况不填。' },
    },
    output: { schema: { type: 'object', additionalProperties: false, properties: {
      ok: { type: 'boolean', required: true },
      version: { type: 'number' },
      loaded: { type: 'boolean' },
      notes: { type: 'array', items: { type: 'string' } },
      fixes: { type: 'array', items: { type: 'string' } },
      message: { type: 'string' },
      error: { type: 'string' },
    } }, render: (_args, value) => textBlocks(value) },
    timeoutMs: 30_000,
    isConcurrencySafe: () => false,
    presentCall: (args) => ({ card: 'generic', kind: 'search', title: 'AI 绘图', rawInput: args }),
    async execute(args, exec) {
      const sessionId = requireSession(exec)
      assertXmlSize(args.xml)
      const prepared = engine.prepareDiagram(args.xml, args.type)
      if (!prepared.ok) return { ok: false, error: prepared.error }
      const version = store.write(sessionId, prepared.xml)
      const loaded = store.current(sessionId).attached
        ? await waitForPanel(store, sessionId, version, confirmTimeoutMs)
        : false
      return {
        ok: true,
        version,
        loaded,
        notes: prepared.notes,
        fixes: prepared.fixes,
        message: loaded
          ? '图已画到画布上。'
          : '图已写入，但工作台面板当前没有打开或还没确认加载，打开面板即可看到。',
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'dsh_drawio_edit',
    description: EDIT_DESCRIPTION,
    parameters: {
      operations: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
        operation: { type: 'string', enum: ['update', 'add', 'delete'], required: true },
        cell_id: { type: 'string', description: 'mxCell 的 id，必须和 new_xml 里的 id 一致；delete 必填。' },
        new_xml: { type: 'string', description: '完整的 mxCell XML（update / add 必填）。' },
      } }, description: '要依次应用的操作。' },
    },
    output: { schema: { type: 'object', additionalProperties: false, properties: {
      ok: { type: 'boolean', required: true },
      version: { type: 'number' },
      loaded: { type: 'boolean' },
      applied: { type: 'number' },
      notes: { type: 'array', items: { type: 'string' } },
      fixes: { type: 'array', items: { type: 'string' } },
      message: { type: 'string' },
      error: { type: 'string' },
    } }, render: (_args, value) => textBlocks(value) },
    timeoutMs: 30_000,
    isConcurrencySafe: () => false,
    presentCall: (args) => ({ card: 'generic', kind: 'search', title: 'AI 绘图', rawInput: args }),
    async execute(args, exec) {
      const sessionId = requireSession(exec)
      const current = store.current(sessionId)
      if (!current.xml) {
        return { ok: false, error: '画布还是空的，先用 dsh_drawio_display 画一张图，再用这个工具修改。' }
      }
      assertXmlSize(current.xml)
      const edited = engine.editDiagram(current.xml, args.operations)
      if (!edited.ok) {
        return { ok: false, error: edited.errors.join('；') || (edited.pageError ? '画布页面解析失败。' : '修改失败。') }
      }
      const version = store.write(sessionId, edited.xml)
      const loaded = store.current(sessionId).attached
        ? await waitForPanel(store, sessionId, version, confirmTimeoutMs)
        : false
      return {
        ok: true,
        version,
        loaded,
        applied: edited.applied,
        notes: edited.notes,
        fixes: edited.fixes,
        message: loaded ? '修改已画到画布上。' : '修改已写入，面板当前没有打开或还没确认加载。',
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'dsh_drawio_get',
    description: '读取当前画布的完整 draw.io XML。画完图或改完图后用它确认画布上现在是什么。',
    parameters: {},
    output: { schema: { type: 'object', additionalProperties: false, properties: {
      ok: { type: 'boolean', required: true },
      xml: { type: 'string' },
      version: { type: 'number' },
      error: { type: 'string' },
    } }, render: (_args, value) => textBlocks(value) },
    timeoutMs: 15_000,
    async execute(_args, exec) {
      const sessionId = requireSession(exec)
      const current = store.current(sessionId)
      if (!current.xml) return { ok: false, error: '画布还是空的。' }
      return { ok: true, xml: current.xml, version: current.version }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'dsh_drawio_inspect',
    description: '检查当前画布（第 1 页）的结构：图形数、连线、每个单元的文字、包围盒，以及互相压住的图形。你看不到画面的像素，用它和引擎给出的 notes 判断图画得对不对。报告里的 isCanvas 为 false 说明这不是一张有效的画布，page 是页名。',
    parameters: {},
    output: { schema: { type: 'object', additionalProperties: false, properties: {
      ok: { type: 'boolean', required: true },
      report: { type: 'object', additionalProperties: true },
      error: { type: 'string' },
    } }, render: (_args, value) => textBlocks(value) },
    timeoutMs: 15_000,
    async execute(_args, exec) {
      const sessionId = requireSession(exec)
      const current = store.current(sessionId)
      if (!current.xml) return { ok: false, error: '画布还是空的。' }
      return { ok: true, report: inspectDiagram(current.xml) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'dsh_drawio_screenshot',
    description: '让工作台面板把当前画布导出成 PNG。导出结果会显示给用户；你拿到的是导出是否成功的报告和画布的结构统计。',
    parameters: {},
    output: { schema: { type: 'object', additionalProperties: false, properties: {
      ok: { type: 'boolean', required: true },
      bytes: { type: 'number' },
      report: { type: 'object', additionalProperties: true },
      message: { type: 'string' },
      error: { type: 'string' },
    } }, render: (_args, value) => textBlocks(value) },
    timeoutMs: 20_000,
    async execute(_args, exec) {
      const sessionId = requireSession(exec)
      if (!store.current(sessionId).attached) {
        return { ok: false, error: '工作台面板没有打开，无法导出截图。请先打开「AI 绘图」工作台。' }
      }
      const { nonce, promise } = store.requestScreenshot(sessionId, 'png')
      const data = await Promise.race([
        promise,
        new Promise((resolve) => setTimeout(() => resolve(null), 10_000)),
      ])
      if (!data) return { ok: false, error: '截图超时，面板没有在 10 秒内返回画布。' }
      return {
        ok: true,
        // 面板回传的是裸 base64（没有 data: 前缀），长度乘 3/4 约等于 PNG 字节数。
        bytes: Math.floor((data.length * 3) / 4),
        report: inspectDiagram(store.current(sessionId).xml),
        message: '画布已导出成 PNG 并显示给用户。',
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'dsh_drawio_guide',
    description: '取某种图的绘图指南：这类图该用哪些形状、样式和布局。只有带指南的类型才需要调用；流程图、ER 图、状态机、思维导图、架构图没有指南，不要调用，也不要借用别的类型的指南。',
    parameters: { type: { type: 'string', required: true, description: '图类型，例如 sequence。' } },
    output: { schema: { type: 'object', additionalProperties: false, properties: {
      ok: { type: 'boolean', required: true },
      text: { type: 'string' },
      error: { type: 'string' },
    } }, render: (_args, value) => textBlocks(value) },
    timeoutMs: 15_000,
    async execute(args, exec) {
      requireSession(exec)
      const result = engine.guide(args.type)
      return result.ok ? { ok: true, text: result.text } : { ok: false, error: result.error }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'dsh_drawio_shapes',
    description: '取 draw.io 形状/图标库的文档：样式语法和形状名。需要某个具体图标时先查它。',
    parameters: { library: { type: 'string', required: true, description: '库名，例如 aws4、kubernetes、flowchart。' } },
    output: { schema: { type: 'object', additionalProperties: false, properties: {
      ok: { type: 'boolean', required: true },
      text: { type: 'string' },
      error: { type: 'string' },
    } }, render: (_args, value) => textBlocks(value) },
    timeoutMs: 15_000,
    async execute(args, exec) {
      requireSession(exec)
      const result = await engine.shapes(args.library)
      return result.ok ? { ok: true, text: result.text } : { ok: false, error: result.error }
    },
  }))
}
```

- [ ] **Step 5: 运行测试确认通过**

Run: `cd "C:/Users/Administrator/Desktop/bisheng-xx/workbenches/dsh-drawio-workbench" && npm test`
Expected: PASS — 13 个新增测试通过

- [ ] **Step 6: 版本号 +1 并打包**

`version` 改为 `0.1.4`，`npm pack --pack-destination "C:/Users/Administrator/Desktop/bisheng-xx/workbenches"`，产出 `dsh-drawio-workbench-0.1.4.tgz`

---

### Task 5: 本机接口

**Files:**
- Create: `workbenches/dsh-drawio-workbench/lib/drawio-protocol.js`
- Create: `workbenches/dsh-drawio-workbench/lib/canvas-routes.js`
- Test: `workbenches/dsh-drawio-workbench/test/canvas-routes.test.js`

**Interfaces:**
- Consumes: `createCanvasStore()`（Task 1）
- Produces:
  - `lib/drawio-protocol.js`：
    - `editorUrl(config: {editorBase: string, editorPath: string, editorLang: string}): string`
    - `EMPTY_DOCUMENT: string`
    - `DRAWIO_CONFIG: {defaultPageVisible: boolean, defaultGridEnabled: boolean, noAutoFocus: boolean}`
  - `lib/canvas-routes.js`：
    - `registerCanvasRoutes(ctx: object, deps: {store: CanvasStore, config: object}): void`
    - 路径：`/api/drawio-workbench/canvas`（GET、POST）、`/api/drawio-workbench/screenshot`（POST）、`/api/drawio-workbench/config`（GET）

- [ ] **Step 1: 写失败的测试 `test/canvas-routes.test.js`**

用假的 `ctx.connection.fetch.register` 收集路由，再直接调用 handler：

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { createCanvasStore } from '../lib/canvas-store.js'
import { registerCanvasRoutes } from '../lib/canvas-routes.js'
import { editorUrl } from '../lib/drawio-protocol.js'

function harness() {
  const routes = new Map()
  const ctx = {
    connection: {
      fetch: {
        register: ({ path, methods, requestBody, fetch: handler }) => {
          routes.set(path, { methods, requestBody, handler })
        },
      },
    },
  }
  const store = createCanvasStore()
  const config = { editorBase: 'http://10.73.2.11:8020', editorPath: '/drawio/index.html', editorLang: 'zh', pollIntervalMs: 600 }
  registerCanvasRoutes(ctx, { store, config })
  return { routes, store, config }
}

const json = (body, method = 'GET') => new Request('http://local/api/drawio-workbench/canvas', {
  method,
  headers: { 'content-type': 'application/json' },
  body: method === 'GET' ? undefined : JSON.stringify(body),
})

test('注册三条路径，canvas 支持 GET 与 POST', () => {
  const { routes } = harness()
  assert.deepEqual([...routes.keys()].sort(), [
    '/api/drawio-workbench/canvas',
    '/api/drawio-workbench/config',
    '/api/drawio-workbench/screenshot',
  ])
  assert.deepEqual(routes.get('/api/drawio-workbench/canvas').methods, ['GET', 'POST'])
  assert.equal(routes.get('/api/drawio-workbench/canvas').requestBody, 'buffered')
})

test('canvas GET 返回版本与内容', async () => {
  const { routes, store } = harness()
  store.write('s1', '<mxfile/>')
  const response = await routes.get('/api/drawio-workbench/canvas').handler(
    new Request('http://local/api/drawio-workbench/canvas?session=s1&since=0'),
  )
  const body = await response.json()
  assert.equal(body.version, 1)
  assert.equal(body.xml, '<mxfile/>')
})

test('canvas GET 拒绝非法会话 id', async () => {
  const { routes } = harness()
  const response = await routes.get('/api/drawio-workbench/canvas').handler(
    new Request('http://local/api/drawio-workbench/canvas?session=../etc'),
  )
  assert.equal(response.status, 400)
})

test('canvas POST 接受当前版本的回传', async () => {
  const { routes, store } = harness()
  store.write('s1', 'a')
  const response = await routes.get('/api/drawio-workbench/canvas').handler(
    json({ session: 's1', version: 1, xml: 'live' }, 'POST'),
  )
  assert.equal(response.status, 200)
  assert.equal(store.current('s1').xml, 'live')
})

test('canvas POST 丢弃过期版本', async () => {
  const { routes, store } = harness()
  store.write('s1', 'a')
  await routes.get('/api/drawio-workbench/canvas').handler(json({ session: 's1', version: 0, xml: 'stale' }, 'POST'))
  assert.equal(store.current('s1').xml, 'a')
})

test('canvas POST 拒绝超过上限的 XML', async () => {
  const { routes } = harness()
  const response = await routes.get('/api/drawio-workbench/canvas').handler(
    json({ session: 's1', version: 1, xml: 'x'.repeat(9 * 1024 * 1024) }, 'POST'),
  )
  assert.equal(response.status, 413)
})

test('screenshot POST 兑现截图请求', async () => {
  const { routes, store } = harness()
  const { nonce } = store.requestScreenshot('s1', 'png')
  const response = await routes.get('/api/drawio-workbench/screenshot').handler(
    json({ session: 's1', nonce, format: 'png', data: 'BASE64' }, 'POST'),
  )
  assert.equal(response.status, 200)
  assert.equal(store.pendingScreenshot('s1'), null)
})

test('config GET 返回编辑器地址与空文档', async () => {
  const { routes } = harness()
  const response = await routes.get('/api/drawio-workbench/config').handler(
    new Request('http://local/api/drawio-workbench/config'),
  )
  const body = await response.json()
  assert.match(body.editorUrl, /^http:\/\/10\.73\.2\.11:8020\/drawio\/index\.html\?/)
  assert.match(body.editorUrl, /embed=1/)
  assert.match(body.editorUrl, /proto=json/)
  assert.match(body.emptyDocument, /<mxfile/)
  assert.equal(body.configure.noAutoFocus, true)
  assert.equal(body.pollIntervalMs, 600)
})

test('editorUrl 带上 embed 参数', () => {
  const url = editorUrl({ editorBase: 'http://10.73.2.11:8020', editorPath: '/drawio/index.html', editorLang: 'zh' })
  assert.match(url, /embed=1/)
  assert.match(url, /configure=1/)
  assert.match(url, /ui=simple/)
  assert.match(url, /lang=zh/)
  assert.match(url, /noSaveBtn=1/)
  assert.match(url, /noExitBtn=1/)
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd "C:/Users/Administrator/Desktop/bisheng-xx/workbenches/dsh-drawio-workbench" && npm test`
Expected: FAIL — `Cannot find module '.../lib/canvas-routes.js'`

- [ ] **Step 3: 写 `lib/drawio-protocol.js`**

```js
import { BLANK_MXFILE } from '@next-ai-drawio/mcp-server/dist/pages.js'

const EDITOR_PARAMS = {
  embed: '1',
  proto: 'json',
  configure: '1',
  ui: 'simple',
  spin: '0',
  libraries: '0',
  noSaveBtn: '1',
  noExitBtn: '1',
  saveAndExit: '0',
  dark: '0',
}

/** draw.io 的编辑器页面：embed + json 协议，跨域可用。 */
export function editorUrl(config) {
  const base = String(config?.editorBase || 'http://10.73.2.11:8020').replace(/\/+$/, '')
  const path = String(config?.editorPath || '/drawio/index.html')
  const url = new URL(path.startsWith('/') ? path : `/${path}`, base)
  for (const [key, value] of Object.entries(EDITOR_PARAMS)) url.searchParams.set(key, value)
  url.searchParams.set('lang', String(config?.editorLang || 'zh'))
  return url.toString()
}

/**
 * 空白文档。带 page/grid 属性的 mxGraphModel 才有白纸和网格，
 * 模型直接写出来的裸 mxGraphModel 什么都没有。
 */
export function withPageDefaults(xml) {
  return String(xml ?? '').replace(
    /<mxGraphModel\b([^>]*?)(\/?)>/g,
    (_match, attrs, slash) => {
      let next = attrs
      if (!/\spage\s*=/.test(next)) next += ' page="1"'
      if (!/\sgrid\s*=/.test(next)) next += ' grid="1"'
      if (!/\sgridSize\s*=/.test(next)) next += ' gridSize="10"'
      return `<mxGraphModel${next}${slash}>`
    },
  )
}

export const EMPTY_DOCUMENT = withPageDefaults(BLANK_MXFILE)

/** 编辑器默认值，随 configure 消息发给 draw.io。 */
export const DRAWIO_CONFIG = {
  defaultPageVisible: true,
  defaultGridEnabled: true,
  noAutoFocus: true,
}
```

- [ ] **Step 4: 写 `lib/canvas-routes.js`**

```js
import { isSessionId } from './canvas-store.js'
import { editorUrl, EMPTY_DOCUMENT, DRAWIO_CONFIG } from './drawio-protocol.js'

const MAX_XML_BYTES = 8 * 1024 * 1024
const MAX_SCREENSHOT_BYTES = 12 * 1024 * 1024

function json(data, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } })
}

function fail(message, status = 400) {
  return json({ error: message }, status)
}

async function readJson(request) {
  const buffer = Buffer.from(await request.arrayBuffer())
  if (!buffer.length) return {}
  try {
    return JSON.parse(buffer.toString('utf8'))
  } catch {
    return null
  }
}

export function registerCanvasRoutes(ctx, { store, config }) {
  const register = (path, methods, handler) => {
    ctx.connection.fetch.register({
      path,
      methods,
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          return await handler(request)
        } catch (error) {
          return fail(error?.message || '工作台处理失败', 500)
        }
      },
    })
  }

  register('/api/drawio-workbench/canvas', ['GET', 'POST'], async (request) => {
    const method = (request.method || 'GET').toUpperCase()
    if (method === 'GET') {
      const params = new URL(request.url, 'http://local').searchParams
      const session = params.get('session') || ''
      if (!isSessionId(session)) return fail('会话标识无效。')
      const since = Number(params.get('since'))
      return json(store.read(session, Number.isSafeInteger(since) ? since : undefined))
    }
    const body = await readJson(request)
    if (!body) return fail('请求内容不是合法的 JSON。')
    const session = String(body.session || '')
    if (!isSessionId(session)) return fail('会话标识无效。')
    const version = Number(body.version)
    if (!Number.isSafeInteger(version)) return fail('缺少画布版本号。')
    const xml = String(body.xml ?? '')
    if (Buffer.byteLength(xml, 'utf8') > MAX_XML_BYTES) return fail('画布内容过大。', 413)
    const result = store.commit(session, version, xml)
    return json({ ok: true, applied: result.applied, version: result.version })
  })

  register('/api/drawio-workbench/screenshot', ['POST'], async (request) => {
    const body = await readJson(request)
    if (!body) return fail('请求内容不是合法的 JSON。')
    const session = String(body.session || '')
    if (!isSessionId(session)) return fail('会话标识无效。')
    const nonce = String(body.nonce || '')
    const data = String(body.data || '')
    if (!nonce || !data) return fail('缺少截图数据。')
    if (Buffer.byteLength(data, 'utf8') > MAX_SCREENSHOT_BYTES) return fail('截图过大。', 413)
    const applied = store.resolveScreenshot(nonce, data)
    return json({ ok: true, applied })
  })

  register('/api/drawio-workbench/config', ['GET'], async () => json({
    editorUrl: editorUrl(config),
    emptyDocument: EMPTY_DOCUMENT,
    configure: DRAWIO_CONFIG,
    pollIntervalMs: Number(config?.pollIntervalMs ?? 600),
  }))
}
```

- [ ] **Step 5: 运行测试确认通过**

Run: `cd "C:/Users/Administrator/Desktop/bisheng-xx/workbenches/dsh-drawio-workbench" && npm test`
Expected: PASS — 9 个新增测试通过

- [ ] **Step 6: 版本号 +1 并打包**

`version` 改为 `0.1.5`，`npm pack --pack-destination "C:/Users/Administrator/Desktop/bisheng-xx/workbenches"`，产出 `dsh-drawio-workbench-0.1.5.tgz`

---

### Task 6: 宿主入口

**Files:**
- Create: `workbenches/dsh-drawio-workbench/index.js`

**Interfaces:**
- Consumes: Task 1 的 `createCanvasStore`、Task 2 的 `createEngine`、Task 4 的 `registerDrawioTools`、Task 5 的 `registerCanvasRoutes`
- Produces: DSH 插件入口 `apply(ctx, config)`
- 依赖的服务：`tools`（注册工具）、`systemPrompt`（注入绘图提示）—— 两者都要写进 `export const inject`，
  否则插件可能先于这两个服务激活，`ctx.tools.register` 会炸、`ctx.systemPrompt` 会静默为空
- 会话归属：绘图提示只注入绑定到本工作台的会话。归属读只读服务 `desktopWorkbenchOwnership`
  的 `read()`（`sessionBindings[会话 id]` 存的是工作台身份 `local-workbenches/dsh-drawio-workbench`），
  不用「面板是否可见」反推。`text` 回调是同步的、归属读取是异步的，所以用 `system-prompt/prepare`
  （在上下文解析之前 await 完）把归属读回来缓存，再由 `text` 回调判断
- 配置：`root` 由 `cordis.patch.yml` 注入（插件数据目录），要在 `Config` 里声明
- 落盘：会话 id 会拼进文件路径，落盘前必须用 Task 1 的 `isSessionId` 收窄

- [ ] **Step 1: 写 `index.js`**

```js
import Schema from '@deepseek-ai/schemastery'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createCanvasStore, isSessionId } from './lib/canvas-store.js'
import { createEngine } from './lib/drawio-engine.js'
import { registerDrawioTools, toolDescriptions } from './lib/drawio-tools.js'
import { registerCanvasRoutes } from './lib/canvas-routes.js'

export const name = 'dsh-drawio-workbench'
export const inject = ['connection', 'tools', 'systemPrompt']
export const Config = Schema.object({
  root: Schema.string().description('插件数据目录，由 cordis.patch.yml 注入'),
  editorBase: Schema.string().default('http://10.73.2.11:8020').description('draw.io 编辑器服务地址'),
  editorPath: Schema.string().default('/drawio/index.html').description('draw.io 编辑器页面路径'),
  editorLang: Schema.string().default('zh').description('draw.io 界面语言'),
  pollIntervalMs: Schema.number().default(600).min(200).max(5000).description('画布轮询间隔（毫秒）'),
  confirmTimeoutMs: Schema.number().default(5000).min(0).max(30000).description('等面板确认加载的最长等待（毫秒）'),
  persist: Schema.boolean().default(false).description('是否把画布按会话落盘，重启后不丢'),
})

const LOG_TAG = '[AI 绘图]'
// 本工作台在桌面工作台目录里的身份：仓库地址小写后的 owner/repo。
// 桌面把会话绑定到工作台时记的就是这个字符串。
const WORKBENCH_IDENTITY = 'local-workbenches/dsh-drawio-workbench'
const PROMPT_CONTEXT_NAME = 'desktop:drawio-workbench'

function logInfo(ctx, message) {
  const text = `${LOG_TAG} ${message}`
  try { ctx?.logger?.info?.(text) } catch { /* ignore */ }
  console.info(text)
}

function logError(ctx, message, error) {
  const detail = error && (error.stack || error.message || error)
  const text = detail ? `${LOG_TAG} ${message}：${detail}` : `${LOG_TAG} ${message}`
  try { ctx?.logger?.error?.(text) } catch { /* ignore */ }
  console.error(text)
}

function createPersistence(root, enabled, ctx) {
  if (!enabled || !root) return { list: () => [], restore: () => null, save: () => {} }
  const dir = join(root, 'canvases')
  try {
    mkdirSync(dir, { recursive: true })
  } catch (error) {
    logError(ctx, '无法创建画布目录，改为只保存在内存里', error)
    return { list: () => [], restore: () => null, save: () => {} }
  }
  return {
    list() {
      try {
        return readdirSync(dir)
          .filter((name) => name.endsWith('.xml'))
          .map((name) => name.slice(0, -4))
          .filter((sessionId) => isSessionId(sessionId))
      } catch {
        return []
      }
    },
    restore(sessionId) {
      // 会话 id 会拼进落盘路径，必须先收窄。
      if (!isSessionId(sessionId)) return null
      try {
        return readFileSync(join(dir, `${sessionId}.xml`), 'utf8') || null
      } catch {
        return null
      }
    },
    save(sessionId, xml) {
      if (!isSessionId(sessionId)) {
        logError(ctx, `会话标识不合法，不落盘：${sessionId}`)
        return
      }
      try {
        writeFileSync(join(dir, `${sessionId}.xml`), xml, 'utf8')
      } catch (error) {
        logError(ctx, `保存画布 ${sessionId} 失败`, error)
      }
    },
  }
}

/**
 * 会话归属：只有绑定到本工作台的会话才注入绘图工作流。
 * 归属来自宿主持久化的 desktopWorkbenchOwnership（会话 id → 工作台身份），
 * 不靠「面板现在可见」反推 —— 面板关掉时会话仍然属于这里。
 * text 回调是同步的、读归属是异步的，所以归属在 system-prompt/prepare
 * （上下文解析之前 await 完）里读一次，缓存下来给 text 用。
 */
function createOwnershipGate(ctx) {
  const owned = new Map()
  let warned = false

  async function refresh(sessionId) {
    const service = ctx.reflect.get('desktopWorkbenchOwnership')
    if (!service) {
      if (!warned) {
        warned = true
        logError(ctx, '读不到 desktopWorkbenchOwnership，本工作台的绘图提示不会注入任何会话', null)
      }
      owned.set(sessionId, false)
      return false
    }
    let state
    try {
      state = await service.read()
    } catch (error) {
      logError(ctx, '读取工作台归属失败', error)
      owned.set(sessionId, false)
      return false
    }
    const result = state?.sessionBindings?.[sessionId] === WORKBENCH_IDENTITY
    owned.set(sessionId, result)
    while (owned.size > 64) owned.delete(owned.keys().next().value)
    return result
  }

  return {
    refresh,
    owns(sessionId) {
      return owned.get(sessionId) === true
    },
  }
}

export function apply(ctx, config) {
  const persistence = createPersistence(config?.root, config?.persist === true, ctx)
  const store = createCanvasStore({
    onChange: (sessionId, item) => persistence.save(sessionId, item.xml),
  })
  const engine = createEngine()
  logInfo(ctx, `工作台服务启动，draw.io 编辑器 ${config?.editorBase ?? '未配置'}`)

  // 进程重启后把落盘的画布读回来
  for (const sessionId of persistence.list()) {
    const xml = persistence.restore(sessionId)
    if (xml) store.restore(sessionId, xml)
  }

  registerCanvasRoutes(ctx, { store, config })
  registerDrawioTools(ctx, { store, engine, config })

  // 归属是异步读的，而上下文的 text 回调是同步的：在上下文解析之前先把归属读回来。
  const ownership = createOwnershipGate(ctx)
  ctx.on('system-prompt/prepare', async (context) => {
    const sessionId = context?.scope?.session?.id
    if (!sessionId) return
    await ownership.refresh(sessionId)
  })

  ctx.systemPrompt.context({
    name: PROMPT_CONTEXT_NAME,
    // 120 是宿主保留给 subagent 委派那段的位置（dsh-system-prompt 的 CONTEXT_ORDERS：
    // SANDBOX_POLICY 110 / APPROVAL_POLICY 115 / SUBAGENT_DELEGATION 120）。
    // 撞号不会报错，但两条上下文的先后就变成「谁先注册谁在前」，不稳。
    // 125 是宿主三个保留位之后、工具段（1000 起）之前的空位。
    order: 125,
    text: ({ scope }) => {
      const sessionId = scope?.session?.id
      if (!sessionId) return ''
      if (!ownership.owns(sessionId)) return ''
      const descriptions = toolDescriptions()
      return [
        '你在「AI 绘图」工作台里。用户想画图时：',
        '1. 图表类型有绘图指南时（dsh_drawio_guide），先查指南再画；没有指南的类型不要调用它。',
        '2. 用 dsh_drawio_display 画图；需要具体图标时用 dsh_drawio_shapes 查形状库。',
        '3. 用 dsh_drawio_inspect 检查结构（图形、连线、重叠），必要时用 dsh_drawio_screenshot 确认画布已渲染。',
        '4. 用户要改图时用 dsh_drawio_edit 做增删改，不要整张重画。',
        '画图的 XML 规则：',
        descriptions.display,
      ].join('\n')
    },
  })

  ctx.on?.('dispose', () => {
    logInfo(ctx, '工作台服务停止')
  })

  return { store }
}
```

- [ ] **Step 2: 冒烟检查导入不会炸**

Run:
```bash
cd "C:/Users/Administrator/Desktop/bisheng-xx/workbenches/dsh-drawio-workbench"
node -e "import('./index.js').then(m => console.log('ok', m.name, typeof m.apply)).catch(e => { console.error(e); process.exit(1) })"
```
Expected: 输出 `ok dsh-drawio-workbench function`

- [ ] **Step 3: 版本号 +1 并打包**

`version` 改为 `0.1.6`，`npm pack --pack-destination "C:/Users/Administrator/Desktop/bisheng-xx/workbenches"`，产出 `dsh-drawio-workbench-0.1.6.tgz`

---

### Task 7: 客户端面板

**Files:**
- Create: `workbenches/dsh-drawio-workbench/client.js`

**Interfaces:**
- Consumes: `/api/drawio-workbench/config`、`/api/drawio-workbench/canvas`、`/api/drawio-workbench/screenshot`
- Produces: DSH 客户端模块，注册工作台「AI 绘图」
- 导出协议（已对 10.73.2.11 上部署的 `EditorUi.js` 逐行核对）：
  - 请求发 `{action: 'export', format, message: <标记>}`；
  - draw.io 把整个请求原样回显在 `data.message` 里，所以回包里的 `data.message.message` 就是这次导出的标记；
  - `spinKey` 只是转圈提示的文案 key，不会被回显，不能拿它当标记；
  - `data.data` 是完整的 `data:image/png;base64,...`，传给宿主前要拆掉前缀（裸 base64）

- [ ] **Step 1: 写 `client.js`**

```js
window.__ModuleLoader__.load({
  id: 'dsh-drawio-workbench',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const API = '/api/drawio-workbench'
    const REPOSITORY = 'https://github.com/local-workbenches/dsh-drawio-workbench'
    // draw.io 回传的 PNG 是完整的 data URL，拆出裸 base64 再传给宿主。
    const PNG_DATA_PREFIX = 'data:image/png;base64,'

    const css = `
      .dwRoot{display:flex;flex-direction:column;height:100%;min-height:0;min-width:0;width:100%;box-sizing:border-box;background:var(--dsw-alias-bg-layer-1,#f4f5f7);color:var(--dsw-alias-label-primary,#1c2430)}
      .dwRoot *,.dwRoot *::before,.dwRoot *::after{box-sizing:border-box}
      .dwBody{flex:1;min-height:0;display:flex}
      .dwCanvas{flex:1;min-width:0;min-height:0;position:relative;display:flex;flex-direction:column}
      .dwFrame{flex:1;min-height:0;border:0;display:block;background:#fff}
      .dwEmpty{flex:1;display:grid;place-items:center;padding:24px;text-align:center;color:var(--dsw-alias-label-secondary,#6b7280);font-size:13px;gap:12px}
      .dwChat{width:360px;flex:0 0 360px;min-width:0;border-left:1px solid var(--dsw-alias-border-weak,#e6e8ec);display:flex;flex-direction:column;min-height:0}
      .dwChatHidden{display:none}
      .dwHint{font-size:12px;padding:8px 12px;background:var(--dsw-alias-bg-layer-2,#fff);border-bottom:1px solid var(--dsw-alias-border-weak,#e6e8ec)}
      @media (max-width:900px){.dwChat{width:280px;flex-basis:280px}}
    `

    function BusinessPanel({ service, entry, active, conversation }) {
      const [config, setConfig] = React.useState(null)
      const [sessionId, setSessionId] = React.useState(null)
      const [status, setStatus] = React.useState('正在连接画布…')
      const [chatOpen, setChatOpen] = React.useState(true)
      const [exportPreview, setExportPreview] = React.useState(null)
      const frameRef = React.useRef(null)
      const sessionRef = React.useRef(null)
      const lastVersionRef = React.useRef(0)
      const pendingVersionRef = React.useRef(0)
      const screenshotRef = React.useRef(null)
      const userExportRef = React.useRef('')

      const send = React.useCallback((action, payload) => {
        const frame = frameRef.current
        if (!frame || !config) return
        try {
          frame.contentWindow.postMessage(JSON.stringify({ action, ...payload }), config.origin)
        } catch (error) {
          setStatus('画布通信失败，请重新打开工作台。')
        }
      }, [config])

      const submit = React.useCallback((xml) => {
        const session = sessionRef.current
        if (!session) return
        if (typeof xml !== 'string' || !xml) return
        // 不用「版本号为 0 就丢掉」这条规则：编辑器在 load 的时候就把当前内容设成了
        // 自动保存的基线（部署版 EditorUi.js:28777 的 lastData = getData()），
        // 加载本身不会触发一次自动保存，所以根本不存在「空文档回传」这回事。
        // 真的按版本号 0 挡掉，用户在助手第一次落笔之前手画的那些改动就永远送不进仓库，
        // 助手后面的 edit 就不是在用户改完的结果上改（规格 §8 的规则）。
        // 版本对不对由仓库判：过期回传（版本号与仓库当前版本不一致）一律丢弃。
        fetch(`${API}/canvas`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ session, version: pendingVersionRef.current, xml }),
        }).catch(() => {})
      }, [])

      React.useEffect(() => {
        let stopped = false
        fetch(`${API}/config`, { cache: 'no-store' })
          .then((response) => response.json())
          .then((data) => {
            if (stopped) return
            setConfig({
              editorUrl: data.editorUrl,
              origin: new URL(data.editorUrl).origin,
              emptyDocument: data.emptyDocument,
              configure: data.configure,
              pollIntervalMs: data.pollIntervalMs || 600,
            })
          })
          .catch(() => { if (!stopped) setStatus('无法读取画布配置，请检查工作台服务。') })
        return () => { stopped = true }
      }, [])

      React.useEffect(() => {
        if (!config) return undefined
        let stopped = false
        let timer = null
        const tick = async () => {
          if (stopped) return
          try {
            const session = service.currentSession()
            if (!session) {
              sessionRef.current = null
              setSessionId(null)
              setStatus('还没有会话。打开对话后助手就能把图画到这里。')
            } else {
              if (session !== sessionRef.current) {
                sessionRef.current = session
                lastVersionRef.current = 0
                pendingVersionRef.current = 0
                setSessionId(session)
              }
              const since = lastVersionRef.current
              const response = await fetch(`${API}/canvas?session=${encodeURIComponent(session)}&since=${since}`, { cache: 'no-store' })
              const data = await response.json()
              if (stopped) return
              if (typeof data.version === 'number') {
                if (data.version !== lastVersionRef.current && typeof data.xml === 'string') {
                  pendingVersionRef.current = data.version
                  send('load', { xml: data.xml, autosave: 1 })
                }
                lastVersionRef.current = data.version
                setStatus(data.attached ? `画布 v${data.version} · 已同步` : `画布 v${data.version} · 等待面板`)
              }
              if (data.screenshot && screenshotRef.current?.nonce !== data.screenshot.nonce) {
                screenshotRef.current = data.screenshot
                send('export', { format: data.screenshot.format, message: data.screenshot.nonce })
              }
            }
          } catch (error) {
            if (!stopped) setStatus('画布服务暂时不可达，正在重试。')
          } finally {
            if (!stopped) timer = setTimeout(tick, config.pollIntervalMs)
          }
        }
        tick()
        return () => { stopped = true; if (timer) clearTimeout(timer) }
      }, [config, send, service])

      React.useEffect(() => {
        if (!config) return undefined
        const handler = (event) => {
          const frame = frameRef.current
          if (!frame || event.source !== frame.contentWindow) return
          if (event.origin !== config.origin) return
          if (typeof event.data !== 'string') return
          let data
          try { data = JSON.parse(event.data) } catch { return }
          if (data.event === 'init') {
            send('load', { xml: config.emptyDocument, autosave: 1 })
          } else if (data.event === 'configure') {
            send('configure', { config: config.configure })
          } else if (data.event === 'load') {
            submit(typeof data.xml === 'string' ? data.xml : '')
          } else if (data.event === 'autosave') {
            submit(typeof data.xml === 'string' ? data.xml : '')
          } else if (data.event === 'export') {
            // draw.io 把整个请求原样回显在 message 里，请求里的 message 就是这次导出的标记，
            // 靠它区分「用户点的导出」和「助手要的截图」。
            const tag = typeof data.message?.message === 'string' ? data.message.message : ''
            const payload = typeof data.data === 'string' ? data.data : ''
            // 回的是完整 data URL，拆出裸 base64 再用。
            const base64 = payload.startsWith(PNG_DATA_PREFIX) ? payload.slice(PNG_DATA_PREFIX.length) : payload
            if (userExportRef.current && userExportRef.current === tag) {
              userExportRef.current = ''
              const link = document.createElement('a')
              link.href = `data:image/png;base64,${base64}`
              link.download = 'drawio-diagram.png'
              link.click()
            } else {
              const request = screenshotRef.current
              if (request && request.nonce === tag) {
                fetch(`${API}/screenshot`, {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ session: sessionRef.current, nonce: request.nonce, format: request.format, data: base64 }),
                }).then(() => { screenshotRef.current = null }).catch(() => {})
              }
              setExportPreview(base64 ? `data:image/png;base64,${base64}` : null)
            }
          }
        }
        window.addEventListener('message', handler)
        return () => window.removeEventListener('message', handler)
      }, [config, send, submit])

      const exportPng = React.useCallback(() => {
        const tag = `user-${Date.now()}`
        userExportRef.current = tag
        send('export', { format: 'png', message: tag })
      }, [send])

      const startConversation = React.useCallback(() => {
        service.run(service.newWorkspaceSession())
      }, [service])

      const body = []
      if (config) {
        body.push(h('iframe', {
          key: config.editorUrl,
          ref: frameRef,
          className: 'dwFrame',
          src: config.editorUrl,
          title: 'draw.io 画布',
          'data-dsh-no-drag': '',
          allow: 'clipboard-read; clipboard-write',
          referrerPolicy: 'no-referrer',
          sandbox: 'allow-scripts allow-same-origin allow-forms allow-downloads allow-popups allow-popups-to-escape-sandbox',
        }))
      } else {
        body.push(h('div', { className: 'dwEmpty' }, '正在连接 draw.io 画布…'))
      }
      if (exportPreview) {
        body.push(h('div', { className: 'dwHint' }, '最近一次导出：', h('a', { href: exportPreview, download: 'drawio-diagram.png' }, '下载 PNG')))
      }

      return h('div', { className: 'dwRoot' },
        h('style', null, css),
        h('header', { 'data-dsh-workbench-toolbar': '', className: 'dwHint', style: { display: 'flex', alignItems: 'center', gap: '12px' } },
          h('strong', null, 'AI 绘图'),
          h('span', null, status),
          h('span', { style: { flex: '1' } }),
          h('button', { type: 'button', 'data-dsh-no-drag': '', onClick: exportPng }, '导出 PNG'),
          h('button', { type: 'button', 'data-dsh-no-drag': '', onClick: () => setChatOpen((value) => !value) }, chatOpen ? '收起对话' : '展开对话')),
        h('div', { className: 'dwBody' },
          h('div', { className: 'dwCanvas' }, body),
          chatOpen
            ? h('aside', { className: 'dwChat' }, conversation)
            : null),
        sessionId ? null : h('div', { className: 'dwEmpty' },
          h('div', null, '这个工作台还没有会话。'),
          h('button', { type: 'button', 'data-dsh-no-drag': '', onClick: startConversation }, '新建工作区并开始对话')))
    }

    function apply(ctx) {
      ctx.effect(() => ctx.desktopWorkbenches.register({
        title: 'AI 绘图',
        repository: REPOSITORY,
        description: '用一句话让 DSH 助手画出 draw.io 图，你可以在同一张画布上接着改。',
        customFrame: true,
        headerLayout: 'compact',
      }, BusinessPanel))
    }

    return { apply, inject: ['desktopWorkbenches'] }
  },
})
```

- [ ] **Step 2: 检查语法**

Run: `cd "C:/Users/Administrator/Desktop/bisheng-xx/workbenches/dsh-drawio-workbench" && node --check client.js`
Expected: 无输出（语法正确）

> `node --check` 对 ESM 顶层 `window` 不会执行，只解析语法。

- [ ] **Step 3: 版本号 +1 并打包**

`version` 改为 `0.1.7`，`npm pack --pack-destination "C:/Users/Administrator/Desktop/bisheng-xx/workbenches"`，产出 `dsh-drawio-workbench-0.1.7.tgz`

---

### Task 8: 包校验与 README

**Files:**
- Create: `workbenches/dsh-drawio-workbench/README.md`
- Create: `workbenches/dsh-drawio-workbench/LICENSE`

**Interfaces:**
- Consumes: 无
- Produces: 可发布的包

- [ ] **Step 1: 写 `README.md`**

```markdown
# dsh-drawio-workbench

DSH Desktop 工作台「AI 绘图」：在会话里用一句话描述，DSH 助手直接产出 draw.io XML 并画到工作台面板的实时画布上；你可以接着手改，助手再改。

## 它怎么工作

- 助手通过 `dsh_drawio_display` / `dsh_drawio_edit` 等工具写图，规则与 next-ai-draw-io 完全一致（复用 `@next-ai-drawio/mcp-server` 的绘图引擎）。
- 宿主持有一份按会话编号的画布，面板每 600 毫秒拉一次；浏览器里的手工修改会回传，用户改的和助手改的是同一张图。
- 面板里的 draw.io 编辑器来自配置的 `editorBase`（默认 `http://10.73.2.11:8020`），那个部署只提供编辑器本体，不存任何画布数据。

## 设置

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `editorBase` | `http://10.73.2.11:8020` | draw.io 编辑器服务地址 |
| `editorPath` | `/drawio/index.html` | 编辑器页面路径 |
| `editorLang` | `zh` | draw.io 界面语言 |
| `pollIntervalMs` | `600` | 画布轮询间隔 |
| `confirmTimeoutMs` | `5000` | 等面板确认加载的最长等待 |

在 DSH Desktop 的插件设置里改。

## 工具

| 工具 | 作用 |
| --- | --- |
| `dsh_drawio_display` | 画一张图（只传 mxStyle 与 mxCell） |
| `dsh_drawio_edit` | 按 id 增删改单元 |
| `dsh_drawio_get` | 读当前画布 XML |
| `dsh_drawio_inspect` | 查画布结构：图形、连线、重叠 |
| `dsh_drawio_screenshot` | 让面板导出 PNG 给用户看 |
| `dsh_drawio_guide` | 取某类图的绘图指南 |
| `dsh_drawio_shapes` | 取形状库文档 |

## 开发

```bash
npm install
npm test          # node --test
npm pack
```

安装到本机 DSH Desktop 后需要重启才能生效。
```

- [ ] **Step 2: 写 `LICENSE`**

MIT 许可证，版权行写 `Copyright (c) 2026 呼总`。完整 MIT 文本。

- [ ] **Step 3: 打包并核对包内容**

```bash
cd "C:/Users/Administrator/Desktop/bisheng-xx/workbenches/dsh-drawio-workbench"
npm pack --pack-destination "C:/Users/Administrator/Desktop/bisheng-xx/workbenches"
tar -tzf "C:/Users/Administrator/Desktop/bisheng-xx/workbenches/dsh-drawio-workbench-0.1.7.tgz"
```

Expected: 包含 `package/package.json`、`package/index.js`、`package/client.js`、`package/cordis.patch.yml`、`package/lib/*.js`、`package/README.md`、`package/LICENSE`；**不含** `node_modules`、`.tgz`、`test/`。

若包里有 `test/`，在 `package.json` 的 `files` 里补 `"lib"` 之外的排除项：`"files": ["index.js", "client.js", "lib", "cordis.patch.yml", "README.md", "LICENSE"]` 已经不含 `test`，核对即可。

- [ ] **Step 4: 版本号 +1 并打包**

`version` 改为 `0.1.8`，`npm pack --pack-destination "C:/Users/Administrator/Desktop/bisheng-xx/workbenches"`，产出 `dsh-drawio-workbench-0.1.8.tgz`（部署用这个）

---

### Task 9: 部署为新的 generation

**Files:**
- Create: `C:\Users\Administrator\AppData\Roaming\orca\chat-scratch\1a71e04f75d7685837a5fd542babea15\deploy-drawio.mjs`（一次性脚本，不进插件包）

**Interfaces:**
- Consumes: `bisheng-desktop/packages/dsh-desktop-market-installer/generations/` 的 `installer.mjs`、`registry.mjs`、`projection.mjs`
- Produces: `dsh-drawio-workbench` 的新 generation + `desired.json` 指针

- [ ] **Step 1: 确认 DSH Desktop 已关闭**

Agent 不自行关闭 Desktop。执行前请用户手动完全退出 DSH Desktop，然后确认：

```bash
tasklist | grep -i "bisheng\|dsh" || echo "no dsh process"
```

（`tasklist` 只读，不做进程管理。若仍有进程，请用户再退一次。）

- [ ] **Step 2: 写部署脚本**

```js
import { installGeneration } from 'file:///C:/Users/Administrator/Desktop/bisheng-xx/bisheng-desktop/packages/dsh-desktop-market-installer/generations/installer.mjs'
import { readDesired, writeDesired, withRegistryLock } from 'file:///C:/Users/Administrator/Desktop/bisheng-xx/bisheng-desktop/packages/dsh-desktop-market-installer/generations/registry.mjs'
import { publishInstalledGeneration } from 'file:///C:/Users/Administrator/Desktop/bisheng-xx/bisheng-desktop/packages/dsh-desktop-market-installer/generations/projection.mjs'

const dshHome = 'C:/Users/Administrator/AppData/Roaming/bisheng/harness'
const profile = 'web'
const pluginName = 'dsh-drawio-workbench'
const version = '0.1.8'
const tgz = 'C:/Users/Administrator/Desktop/bisheng-xx/workbenches/dsh-drawio-workbench-0.1.8.tgz'

const result = await installGeneration({
  dshHome,
  profile,
  pluginSpec: `file:${tgz}`,
  sourceSpec: tgz,
  expectedPluginName: pluginName,
  expectedVersion: version,
  nodeExecutablePath: process.execPath,
  pnpmEntryPath: 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/pnpm/bin/pnpm.cjs',
  onTrace: (line) => console.log('[trace]', line),
})
console.log('install:', JSON.stringify(result.ok), result.generation?.id)

const current = await readDesired(dshHome)
const next = [...current.filter((id) => !id.startsWith(`${pluginName}+`)), result.generation.id]
await withRegistryLock(dshHome, async () => {
  await writeDesired(dshHome, next)
  await publishInstalledGeneration(dshHome, pluginName, profile, { syncBundles: true })
})
console.log('desired:', next.join(', '))
```

- [ ] **Step 3: 运行脚本**

Run: `node "C:/Users/Administrator/AppData/Roaming/orca/chat-scratch/1a71e04f75d7685837a5fd542babea15/deploy-drawio.mjs"`
Expected: `install: true dsh-drawio-workbench+0.1.8+<hash>`，`desired:` 列出三个 generation（含既有的两个工作台）

若 `installGeneration` 失败且提示 npm registry 不可达，说明 `@next-ai-drawio/mcp-server` 拉不下来。此时按 Task 2 Step 4 的回退思路，把它需要的 `dist` 子集 vendor 进插件（放进 `lib/vendor/`），并把 `package.json` 的依赖去掉，再重新打包部署。

- [ ] **Step 4: 核对安装结果**

```bash
ls "C:/Users/Administrator/AppData/Roaming/bisheng/harness/profiles/.generations/live/"
cat "C:/Users/Administrator/AppData/Roaming/bisheng/harness/profiles/.generations/live/dsh-drawio-workbench+0.1.8+"/generation.json
ls "C:/Users/Administrator/AppData/Roaming/bisheng/harness/profiles/web/node_modules/dsh-drawio-workbench/"
```

Expected: generation 目录存在；`profiles/web/node_modules/dsh-drawio-workbench/` 里的 `index.js`、`client.js`、`lib/` 与源码一致；`profiles/web/package.json` 的 `dsh.profile.bundles` 含 `dsh-drawio-workbench`。

- [ ] **Step 5: 清理旧 generation（可选）**

只有当 `desired.json` 里已没有旧 id、且 Desktop 处于关闭状态时才执行：

```js
import { sweepRegistry } from 'file:///C:/Users/Administrator/Desktop/bisheng-xx/bisheng-desktop/packages/dsh-desktop-market-installer/generations/registry.mjs'
const dshHome = 'C:/Users/Administrator/AppData/Roaming/bisheng/harness'
await sweepRegistry(dshHome)
```

本插件是首次安装，没有旧 generation，这一步通常无事可做。

---

### Task 10: 本机实测与交付

**Files:**
- Modify: `workbenches/dsh-drawio-workbench/README.md`（把实测结论补进「已知限制」）

**Interfaces:**
- Consumes: Task 9 装好的插件
- Produces: 实测记录

- [ ] **Step 1: 请用户重启 DSH Desktop**

告诉用户：完全退出并重新打开 DSH Desktop，然后回来说「重启好了」。

- [ ] **Step 2: 确认插件已加载**

在 DSH Desktop 的「工作台市场 → 已安装」里找到「AI 绘图」，状态为「运行中」；左侧栏顶部的工作台切换器里能选到它。

- [ ] **Step 3: 跑完下面这张实测表，逐项记录证据**

| # | 操作 | 期望 | 结果 |
| --- | --- | --- | --- |
| 1 | 打开工作台 | 出现工具栏 + 画布区 + 空的对话区 | |
| 2 | 点「新建工作区并开始对话」 | 创建会话，对话区出现原生对话 | |
| 3 | 说「画一个用户下单到发货的流程图」 | 助手调 `dsh_drawio_display`，画布出现流程图 | |
| 4 | 看助手工具结果 | `ok:true`、`loaded:true`、`version:1` | |
| 5 | 在画布里手动拖动一个方框 | 面板回传，助手再 `dsh_drawio_get` 能看到改动 | |
| 6 | 说「把审批节点加进去」 | 助手调 `dsh_drawio_edit`，画布上多出节点 | |
| 7 | 助手调 `dsh_drawio_inspect` | 返回图形数、连线、重叠 | |
| 8 | 助手调 `dsh_drawio_screenshot` | 面板出现「最近一次导出」，可下载 PNG | |
| 9 | 助手说「画个 AWS 架构图」 | 助手先 `dsh_drawio_shapes` 查 aws4 再画 | |
| 10 | 切到另一个会话 | 画布换成那个会话的（空的） | |
| 11 | 关闭工作台面板后让助手画图 | 工具返回「面板当前没有打开或还没确认加载」，**不谎报成功** | |
| 12 | 断开 10.73.2.11（不可达时） | 面板提示画布服务不可达，工具返回「面板未连接」 | |

第 12 项若本机无法断网（无权限改网络），标为「未实测」。

- [ ] **Step 4: 把结果写进 README 的「已知限制」**

逐条写：实测通过的项、失败的项及其现象、没测的项（尤其 12）。

- [ ] **Step 5: 交付说明**

列出：改动文件、插件版本、装机路径、实测结果表（通过 / 未通过 / 未实测）、以及需要用户自己做的事（重启、重新安装）。
