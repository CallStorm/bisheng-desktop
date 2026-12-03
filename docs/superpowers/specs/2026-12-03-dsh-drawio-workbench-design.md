# 设计：DSH 工作台「AI 绘图」（dsh-drawio-workbench）

日期：2026-12-03
状态：设计已确认，待实现

把已部署的 `next-ai-draw-io`（`http://10.73.2.11:8020/`）做成一个 DSH Desktop 工作台插件：
用户在 DSH 会话里用自然语言描述，**DSH 助手自己画出 draw.io 图**，图画在工作台面板的实时画布上，
用户可以接着手改，助手再改。

## 1. 目标与非目标

### 目标

1. 新增一个 DSH Desktop 工作台插件包 `dsh-drawio-workbench`（工作台名「AI 绘图」）。
2. 助手通过工具直接产出 draw.io XML，画到工作台面板的实时画布上。
3. 画布可由用户手工编辑，助手的下一次修改基于用户改完的结果，不覆盖。
4. 助手能"看见"自己画的图（截图回传），从而自查纠错。
5. **不修改 `10.73.2.11` 上的任何部署内容。**该部署只贡献 draw.io 编辑器本体。

### 非目标（第一版不做）

- 多画布 / 多页面
- 版本历史与撤销
- 形状模板库的业务化封装
- 导出到本地文件（只支持导出 PNG 供助手查看）
- 接入 `next-ai-draw-io` 的模型配置（`/api/chat` 通路完全不用）

## 2. 方案选择

评估了三个架构：

| 方案 | 要点 | 结论 |
| --- | --- | --- |
| **A. 插件自带画布** | 助手工具 → 宿主画布仓库 → 面板 iframe draw.io；8020 只提供编辑器 | **采用**。不动服务器，本机可完整实测 |
| B. 远程化 MCP server | 在 10.73.2.11 上跑 `@next-ai-drawio/mcp-server`，走 DSH 原生 `streamable-http` MCP 通路 | 不采用。需改服务器（当前无 SSH 权限），且该 server 现仅支持 stdio |
| C. 扩展已部署 Next 应用 | 给 app 加 `/api/drawio/canvas`，画布状态服务端化 | 不采用。需改服务器并重构 `diagram-context.tsx` 的纯客户端状态，改动面最大 |

B 的收益（版本历史、跨端共享画布）留作后续评估。

## 3. 关键事实（设计依据）

以下均在 2026-12-03 实测或读码确认，是设计成立的前提。

| 事实 | 出处 | 对设计的影响 |
| --- | --- | --- |
| `display_diagram` / `edit_diagram` / `append_diagram` **在浏览器执行**，服务端没有设置/读取画布的 API | `lib/chat-tools.ts` 注释 | 助手不能靠调用 8020 接口画图 |
| `public/drawio/` 是 `scripts/fetch-drawio.mjs` 下载的**官方 draw.io 原版** | 仓库 `packages/../public/drawio` | iframe 用标准 embed 协议即可 |
| `http://10.73.2.11:8020/drawio/index.html` 返回 200，**无 `X-Frame-Options`、无 `frame-ancestors`、无 CSP** | 实测 HEAD | 可跨域 iframe |
| 应用**不发 CORS 头**；`/api/*` 受 `x-origin-secret` / `x-access-code` 约束（`proxy.ts`、`lib/access-code.ts`） | 读码 | 面板不能直接 fetch 8020，必须经宿主 |
| draw.io embed 协议：`{action:'load'|'configure'}` 出，`{event:'init'|'configure'|'load'|'autosave'|'export'}` 回 | `components/canvas/drawio-frame.tsx` | 面板照抄这套已验证的握手 |
| 上游 `@next-ai-drawio/mcp-server`（Apache-2.0，已发布 npm）导出 `prepareNewDiagram` / `editDiagram` / `getDiagramGuide` / `getShapeLibrary` | `packages/mcp-server/src/*.ts` | 绘图规则不重写，助手画图质量与 8020 应用一致 |
| 上游引擎的 XML 工具依赖全局 `DOMParser` / `XMLSerializer`，调用前必须 `installDomPolyfill()` | 实测：不装垫片会抛 `DOMParser is not defined` | 引擎适配层先装垫片 |
| 宿主工具的 `execute(args, exec)` 中 `exec.agent.session.id` 是当前会话 | `packages/dsh-desktop-enterprise/work-resources.js` | 工具能定位"这张画布" |
| `ctx.systemPrompt.context({name, order, text: ({scope}) => …})` 可按会话注入系统提示 | 同上 | 把 XML 规则喂给助手 |
| 客户端 `service.currentSession()` 返回当前主视图保留的会话 | `packages/dsh-desktop-workbenches/client.js` | 面板知道该显示哪张画布 |
| 本地工作台约定：工作台身份用 `https://github.com/local-workbenches/<name>` 占位 | `workbenches/dsh-smart-scheme-review/client.js` | 本插件沿用 |

## 4. 架构

```
┌──────────────── 宿主进程（Harness）────────────────┐
│                                                    │
│  DSH 助手                                         │
│    │ ctx.tools.register(dsh_drawio_*)             │
│    ▼                                              │
│  CanvasStore  {version, xml, appliedVersion, …}   │
│    ▲                          │                   │
│    │ POST canvas (回传)        │ GET canvas (轮询) │
└────┼──────────────────────────┼───────────────────┘
     │                          ▼
┌──────────────── 客户端（DSH Desktop）─────────────┐
│  工作台面板 BusinessPanel                          │
│    ├─ toolbar  (data-dsh-workbench-toolbar)        │
│    ├─ draw.io iframe  ←── postMessage ──→  :8020   │
│    └─ 宿主 conversation 节点（可收起）              │
└────────────────────────────────────────────────────┘
```

数据流一句话：**助手写的是宿主里的画布仓库；浏览器是画布内容的最终权威，通过 autosave 回传真实内容。**

## 5. 包结构

```
workbenches/dsh-drawio-workbench/
├─ package.json
├─ cordis.patch.yml
├─ README.md
├─ index.js              宿主入口：配置、工具、本机接口
├─ lib/
│  ├─ canvas-store.js    画布仓库
│  ├─ drawio-tools.js    助手的 6 个工具 + 系统提示
│  └─ drawio-protocol.js 编辑器 URL、空文档、页面默认值
└─ client.js             客户端面板 + draw.io 驱动
```

### 5.1 package.json 要点

- `name`: `dsh-drawio-workbench`，`version`: `0.1.0`，`"type": "module"`
- `main` 与 `exports["."]` → `./index.js`；`exports["./client"]` → `./client.js`
- `dsh.bundle.patch` → `"./cordis.patch.yml"`；`dsh.client.platform` → `"web"`
- `dsh.client.inject` → `["dsh-desktop-workbenches"]`
- `dependencies`: `@deepseek-ai/schemastery`、`@next-ai-drawio/mcp-server`
- `peerDependencies`: `@deepseek-ai/cordis`、`@deepseek-ai/dsh-client-connection`
- `files`: 含 `cordis.patch.yml`、`index.js`、`lib/`、`client.js`

### 5.2 cordis.patch.yml

```yaml
- insert:
    - id: dsh-drawio-workbench
      name: dsh-drawio-workbench
      config:
        root: !!js dshHomePath('dsh-drawio-workbench')
```

### 5.3 工作台注册（client.js）

```js
ctx.effect(() => ctx.desktopWorkbenches.register({
  title: 'AI 绘图',
  repository: 'https://github.com/local-workbenches/dsh-drawio-workbench',
  description: '用一句话让 DSH 助手画出 draw.io 图，你可以在同一张画布上接着改。',
  customFrame: true,
  headerLayout: 'compact',
}, BusinessPanel))
```

`customFrame: true` 让画布占满主内容区；对话以可收起的侧栏放在右侧，用宿主传入的 `conversation` 节点，
不自建聊天界面。

## 6. 宿主端

### 6.1 配置

```js
export const Config = Schema.object({
  editorBase: Schema.string().default('http://10.73.2.11:8020').description('draw.io 编辑器服务地址'),
  editorPath: Schema.string().default('/drawio/index.html').description('draw.io 编辑器页面路径'),
  editorLang: Schema.string().default('zh').description('draw.io 界面语言'),
  pollIntervalMs: Schema.number().default(600).min(200).max(5000).description('画布轮询间隔（毫秒）'),
  confirmTimeoutMs: Schema.number().default(5000).min(0).max(30000).description('等面板确认加载的最长等待（毫秒）'),
  persist: Schema.boolean().default(false).description('是否把画布按会话落盘，重启后不丢'),
})
```

### 6.2 画布仓库（lib/canvas-store.js）

按会话 id 存一份：

```
{ version, xml, appliedVersion, attached, updatedAt }
```

- `version` —— 每次宿主写入 +1，是画布的版本号
- `xml` —— 当前画布的完整 `<mxfile>` XML
- `appliedVersion` —— 浏览器已确认加载到的版本
- `attached` —— 该会话当前是否有面板连接

三个操作：

| 操作 | 语义 |
| --- | --- |
| `write(sessionId, xml)` | 助手写入：`version++`，`xml = 新值`，返回新 `version` |
| `commit(sessionId, version, xml)` | 浏览器回传：**仅当 `version === store.version` 才接受**（过期回传丢弃）；接受后 `appliedVersion = version`、`xml = 浏览器内容` |
| `restore(sessionId, xml)` | 进程重启后从磁盘恢复：版本号从 1 起算，`appliedVersion` 为 0（面板还没确认） |
| `read(sessionId, since)` | 面板拉取；`since >= version` 时只回版本号不带 XML |

每次 `write` / `commit` / `restore` 后触发 `onChange(sessionId, item)` 回调，落盘由宿主实现；
回调抛错不影响画布本身。

`persist: true` 时额外写 `root/canvases/<sessionId>.xml`，进程重启后恢复。

### 6.3 本机接口

全部 `ctx.connection.fetch.register`，`requestBody: 'buffered'`（GET 也必须是 `'buffered'`，见
[[dsh-workbench-plugin-gotchas]]）。

| 路径 | 方法 | 入参 | 出参 |
| --- | --- | --- | --- |
| `/api/drawio-workbench/canvas` | GET | `session`、`since` | `{version, appliedVersion, xml?, attached, screenshot?}` |
| `/api/drawio-workbench/canvas` | POST | `{session, version, xml}` | `{ok, applied}` |
| `/api/drawio-workbench/screenshot` | POST | `{session, nonce, format, data}` | `{ok}` |
| `/api/drawio-workbench/config` | GET | — | `{editorUrl, lang, pollIntervalMs}` |

`screenshot` 字段是可选的截图请求 `{nonce, format}`，只在助手请求截图后出现一次（见 7.4）。

校验：`session` 必须匹配 `^[A-Za-z0-9_-]{1,64}$`；`xml` 上限 8 MB；非法输入返回 400 并带中文错误。

### 6.4 助手的工具

`ctx.tools.register` 注册 6 个工具。工具描述采用上游 `lib/chat-tools.ts` 的原文规则
（XML 校验规则、命名样式用法、`&lt;br&gt;` 换行、只给 mxStyle + mxCell 等），使助手产出的 XML
与 8020 应用里一致。

| 工具 | 参数 | 行为 |
| --- | --- | --- |
| `dsh_drawio_display` | `{xml, type?}` | `prepareNewDiagram(xml, {}, type)` 校验并组装成 `<mxfile>`；成功则 `write` 到仓库 |
| `dsh_drawio_edit` | `{operations:[{operation, cell_id?, new_xml?}]}` | `editDiagram(currentXml, operations, { page_index: 0 })`；`delete` 自动级联子单元与边 |
| `dsh_drawio_get` | `{}` | 返回当前 XML 与单元统计 |
| `dsh_drawio_inspect` | `{}` | 返回从 XML 算出的结构报告：图形数、连线、标签、包围盒、互相压住的图形 |
| `dsh_drawio_screenshot` | `{}` | 请求面板导出 PNG，回传导出结果与结构统计（PNG 本身显示给用户） |
| `dsh_drawio_guide` | `{type}` | `getDiagramGuide(type)` |
| `dsh_drawio_shapes` | `{library}` | `getShapeLibrary(library)` |

实现约束：

- 工具 `output.render(args, value)` **必须返回内容块数组**，例如
  `[{ type: 'text', text: JSON.stringify(value) }]`；返回裸字符串会让框架在
  `content.some is not a function` 上崩溃。
- `execute(args, exec)` 用 `exec.agent.session.id` 取会话 id；取不到就报错"当前没有活动会话"。
- `dsh_drawio_display` / `dsh_drawio_edit` 写入后，若该会话 `attached` 为真，最多等 5 s
  面板确认加载（轮询仓库的 `appliedVersion`），把"已加载 / 未确认"如实写进返回值；
  `attached` 为假则不等，立即返回。
- 上游引擎的 XML 工具用全局 `DOMParser` / `XMLSerializer`，调用前必须先执行
  `installDomPolyfill()`（`@next-ai-drawio/mcp-server/dist/dom.js`），否则
  `DOMParser is not defined`。

**与初稿的一处偏离**（2026-12-03 实测后修订）：初稿写「`dsh_drawio_screenshot` 回传图片内容块」。
本机 harness 的图片块是 `{type:'image', attachment: ImageAttachmentRef}`
（`dsh-llm/lib/types/types.d.ts:61`），需要部署级 attachment 服务，Profile 里没有可注入的
`attachments` 服务；而把 PNG base64 塞进模型上下文会消耗数万 token。因此截图工具改为只返回
文本报告与结构统计，PNG 交给**用户**看（面板预览 + 工具栏下载）；助手自查改用
`dsh_drawio_inspect` 的结构报告。代价是助手看不到像素。

### 6.5 系统提示

`ctx.systemPrompt.context({name: 'desktop:drawio-workbench', order: 120, text: ({scope}) => …})`：
仅在本工作台归属的会话里注入，内容为「先 `dsh_drawio_guide` 查指南 → `dsh_drawio_display` 出图
→ `dsh_drawio_screenshot` 自查 → 需要微调时用 `dsh_drawio_edit`」的工作流与 XML 硬规则。

会话归属用只读服务 `desktopWorkbenchOwnership` 的 `read()` 判断，不用可见面板反推。

## 7. 客户端面板

### 7.1 布局

```
<header data-dsh-workbench-toolbar>
  AI 绘图 · 画布 v12（已同步）    [导出 PNG] [收起对话]
</header>
<div class="body">
  <div class="canvas"><iframe drawio /></div>
  <aside class="chat">{conversation}</aside>
</div>
```

- 工具栏是文档中**唯一**带 `data-dsh-workbench-toolbar` 的元素，跨整个 customFrame 宽度
- 面板与其中的 iframe 加 `data-dsh-no-drag`，避免宿主把交互区当拖动区
- 首次进入且无会话：画布区显示空状态与「新建工作区并开始对话」按钮（走
  `service.run(service.newWorkspaceSession())`），对话区不显示
- 有会话：显示 iframe 与宿主 conversation 节点

### 7.2 draw.io 驱动

编辑器地址：

```
{editorBase}{editorPath}?embed=1&proto=json&configure=1&ui=simple&lang={lang}
  &spin=0&libraries=0&noSaveBtn=1&noExitBtn=1&saveAndExit=0&dark=0
```

握手与事件（照搬 `components/canvas/drawio-frame.tsx`）：

| 收到 | 回 / 做 |
| --- | --- |
| `{event:'init'}` | 发 `{action:'load', xml: 空文档, autosave:1}` |
| `{event:'configure'}` | 发 `{action:'configure', config:{defaultPageVisible:true, defaultGridEnabled:true, noAutoFocus:true}}` |
| `{event:'load'}` | 标记已加载；POST 回 `{session, version, xml}` 确认 |
| `{event:'autosave'}` | 取画布最新 XML，POST 回 `{session, version, xml}` |
| `{event:'export'}` | 交给截图流程 |

- 所有 `postMessage` 的目标 origin 严格锁定为 `editorBase` 的 origin
- 空文档 = `withPageDefaults(BLANK_MXFILE)`：给 `<mxGraphModel>` 补 `page="1" grid="1" gridSize="10"`

### 7.3 轮询

每 `pollIntervalMs`：

1. `session = service.currentSession()`；为空则显示空状态并停止提交
2. 会话变了 → 重置本地 `lastVersion`、`pendingVersion`
3. `GET /api/drawio-workbench/canvas?session=&since=lastVersion`
4. 返回的 `version` 与本地不同 → 向 iframe 发 `{action:'load', xml}`，记 `pendingVersion = version`
5. iframe 的 `{event:'load'}` 到达 → POST `{session, version: pendingVersion, xml}`，更新 `lastVersion`

### 7.4 截图

助手调 `dsh_drawio_screenshot` 时，宿主在仓库里生成一次性 `nonce` 并记下格式，画布 GET 的响应里
带出 `screenshot: {nonce, format}`。面板轮询时取到它，就向 iframe 发
`{action:'export', format:'png', spinKey: nonce}`；收到 `{event:'export', data}`（base64 PNG）后
POST 到 `/api/drawio-workbench/screenshot`。宿主把 PNG 交给工具作为图片内容块，并把该 `nonce` 作废
（同一次请求不会重复触发导出）。

## 8. 时序与冲突处理

```
助手 display → 仓库 version=5
面板轮询拿到 v5 → iframe load → {event:'load'} → POST {version:5, xml:live}
助手 edit   → 基于仓库里的 live 改 → version=6
面板轮询拿到 v6 → iframe load → autosave → POST {version:6, xml:live2} → 仓库接受
用户手改    → autosave → POST {version:6, xml:live3} → 仓库接受，xml=live3
```

规则：

- 回传的 `version` 与仓库当前 `version` 不一致 → **一律丢弃**（过期回传）
- 助手连写两次 → 面板可能只应用最后一版，以最新为准，不会旧版覆盖新版
- 用户手改后的内容就是仓库内容，助手的下一次 `edit` 以它为基础

## 9. 错误处理

| 情况 | 表现 |
| --- | --- |
| 8020 不可达 / iframe 打不开 | 面板显示「画布服务不可达（地址）」；工具返回「面板未连接，无法显示」，**不谎报成功** |
| 面板未打开（`attached === false`） | 工具立即返回「画布已写入，但当前没有打开的工作台面板」，不等待 |
| XML 非法 | `prepareNewDiagram` / `editDiagram` 的错误原文退回给模型，让模型改 |
| 写入后 5 s 面板未确认 | 返回「画布已更新但面板未确认加载」，pending 版本留给面板下次轮询补上 |
| 截图超时（10 s） | 返回「截图超时」，模型可退回用 `dsh_drawio_get` 拿 XML |
| 会话切换 / 面板关闭 | 面板停止提交；宿主保留最后状态 |
| XML 超 8 MB | 宿主返回 400，工具转成「内容过大，请分批绘制」 |

## 10. 测试

### 10.1 单元（Node 自测脚本）

- `canvas-store`：`write` / `commit` 的版本推进；过期 `commit` 被丢弃；`read(since)` 在版本未变时不含 XML
- XML 组装：`prepareNewDiagram` 对「只有 mxCell」「带 wrapper」「缺根单元」「重复 id」的四种输入的行为
- `editDiagram` 的 update / add / delete 与 delete 的级联

### 10.2 本机实测清单

装包 → 重启 DSH Desktop → 打开工作台 → 新建会话 → 让助手画流程图 → 画布出图 →
助手截图自查 → 用户手改 → 助手再改（应基于手改结果）→ 切换会话 → 面板跟随。

边界：无会话进入工作台、面板未打开时调用工具、8020 断连、会话切换、导出 PNG。

未实测项在交付说明里逐条标为「待验证」。

## 11. 交付与部署

1. 源码落在 `C:\Users\Administrator\Desktop\bisheng-xx\workbenches\dsh-drawio-workbench\`
2. `npm pack` 产出 `.tgz`；用 `tar -tzf` 核对包内文件
3. 用桌面自己的 installer 装成**新 generation + `desired.json` 指针前移**
   （`bisheng-desktop/packages/dsh-desktop-market-installer/generations/`），旧 generation 清理
4. **由用户手动完整退出并重新打开 DSH Desktop**（Agent 不自行重启宿主）
5. 按 10.2 逐项实测并记录证据

### 已知风险

- `@next-ai-drawio/mcp-server` 在装包时由 pnpm 拉取，需要 npm registry 可达。
  不通则改为把它的 `dist` 子集 vendor 进插件（离线回退），代价是包体变大、需同步上游。
- `dsh_drawio_screenshot` 的图片内容块是否被 harness 接受未验证。
- `10.73.2.11` 的可达性依赖 VPN；本机不可达时实测只能覆盖错误路径。

## 12. 与既有约定的关系

- 复用 `dsh-workbench-generation-deploy` 的发布路径（新 generation + 指针前移），不走"改 live generation"
- 遵守 `dsh-workbench-plugin-gotchas`：`render()` 返回内容块数组、GET 路由用 `requestBody:'buffered'`、
  任何代码改动都需要重启 Desktop
- 遵守 `bisheng-desktop/packages/dsh-desktop-workbenches/development-guide.zh.md`：
  `Config` 是 Schemastery schema、`exports["./client"]` 必填、`dsh.client.inject` 含
  `dsh-desktop-workbenches`、本机接口在自己的 `/api/<id>/` 前缀下、不自建聊天界面、
  工具栏标记唯一、不遮挡宿主公共入口
