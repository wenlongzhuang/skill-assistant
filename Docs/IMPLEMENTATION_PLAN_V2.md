# Skill Assistant 实施计划 v2（基于本机 DSH v0.2.2-rc.5 源码核对）

> v1 见 `IMPLEMENTATION_PLAN.md`。v2 只写核对源码后**确定可行**的路径，以及两处需要取舍的地方。

## A. 已核对的真实机制

| 需求 | 机制 | 证据 |
|---|---|---|
| 拿到本机全部 skill | Host `ctx.skills.snapshot({ cwd, scope })`，summary 含 `name/description/whenToUse/path/source/invocation` | `dsh-skill/src/index.ts` |
| Client 拿 skill 目录 | `ctx.remote.skills.list({ sessionId }, signal)`（Session 级 Remote，冷会话也能读） | `dsh-api-session-controller/src/skill-catalog.ts` |
| Client 拿会话 cwd | `ctx.sessions` 的 `useSessions(s => s.byId[sessionId]?.cwd)` | `ConversationContent.tsx` 同款用法 |
| 面板挂载点 | `conversation.composer.dock`（`kind:list, scope:session`，渲染器是 flex 行、`justify-content:center`） | `InputBar.tsx` + `InputBar.module.css` |
| 持久化 | `ctx.storageDomain.open(spec)`（`@deepseek-ai/dsh-storage-domain` 已在 `dsh-base` 里挂载，backend=json） | `dsh-base/cordis.patch.yml`、`storage-domain/src/spec.ts` |
| 过滤模型侧目录 | 在**全局层**注册同名 provider（rank 1，压过一切）代理原 catalog，`list()` 时按 `scope` 的会话配置过滤；`get()` 内部调用原始 `ctx.skills.get(name, {...options, scope: undefined})` 取正文 | `dsh-skill/src/index.ts`: layers 合并规则、`registerProvider()`、`RUNTIME_RANK=250` |

**关键发现**：`scope` 就是 agent 对象，parent chain 由 preset 建立，**内核不提供"从 scope 反查 sessionId"的公开 API**。
所以过滤要能生效，必须由浏览器告诉 Host：当前面板绑定的是哪个 session。面板本来就带着 `sessionId`
（slot 是 session scope），拖拽/开关时顺带上报，Host 记录"活跃会话"（带 TTL），provider 侧按它取配置。

## B. 两处需要取舍的地方（我按推荐方案做，看不用改）

### B1. 面板位置：输入框上方标签行 vs 侧边栏面板

- **推荐：`conversation.composer.dock`（输入框上方）**。符合"顶部面板可折叠"，会话上下文天然正确，
  直接拿到 `sessionId`。代价：dock 是居中的 flex 行，高度要克制——折叠时是一枚小胶囊
  「Skill Assistant · 3/12 启用」，展开时在输入框上方浮出一块卡片（`position:absolute`，
  不挤压对话流）。列表内容用内部滚动，最大高度 ~280px。
- 备选：`sidebar.panel`（左侧栏页面，空间大），但"顶部面板"语义丢失，且要自己处理会话切换。
- **代价**：如果以后要"大列表 + 拖拽到全屏"，只是把同一个组件挪到 sidebar，不改 Host。

### B2. 禁用必须影响模型 vs 只影响 UI

- **推荐：两边都做**：①Client 的 `/` 菜单按配置过滤（`skills/list` 是远程调用，Client 拦不到，所以
  `/` 菜单的过滤只能靠 **Host 侧 provider 代理**，见 A 表最后一行）；②模型目录与 `skill` 工具同样被
  provider 代理过滤，禁用后模型看不到也加载不到。
- 前提：浏览器上报活跃 session（见 A 表最后一段）。若用户从别的终端/其他页面开同一会话，
  Host 仍按"最近一次上报的会话"生效——这是本机制的已知边界，会写进交付说明。
- **退一步的方案**（如果不接受"浏览器上报驱动 Host 过滤"）：只做 UI 层过滤 + 备注管理，禁用仅影响
  `/` 菜单显示。功能价值打折，但零侵入。

## C. 数据模型

```ts
// 落盘（storage domain: name='session_skill_config', version=1, layout='single'）
interface StoredSessionConfig {
  sessionId: string;
  items: Array<{ id: string; enabled: boolean; note: string }>;  // 顺序 = 列表顺序
  collapsed: boolean;
  updatedAt: number;
}
```

- 只存用户改动（顺序/开关/备注/折叠），名称与描述实时取自 catalog，skill 升级后不会显示过期描述。
- 读取时合并：`catalog ∩ items`（catalog 里消失的 skill 标记 `missing: true` 置灰，不静默删除）。

```ts
// 面板里的行（SkillNode 的实现）
interface SkillRow {
  id: string;            // = name
  name: string;
  type: string;          // = source（project-dsh / user-agents / bundled …）
  description: string;
  tags: string[];        // metadata.tags，没有则空
  note: string;
  enabled: boolean;
  source: 'filesystem' | 'registry';
  path: string;
  disabledModelInvocation: boolean;  // = !invocation.modelInvocable
}
```

## D. 交互（验收逐条对应）

1. 折叠态：输入框上方一枚胶囊 → 点击展开；状态持久化到会话配置。
2. 展开态：标题行（全选/清空/刷新）+ 搜索框 + 两栏：
   - 左「全部 Skill」（catalog 中尚未加入本会话的）
   - 右「本会话」（已加入，可上下拖动排序）
3. 拖拽：左 → 右 = 添加；右内部拖动 = 排序；已存在于右栏再次拖入 = **移动到底部 + 高亮 1.2s**（不复制）。
   同时保留「＋」按钮，桌面/触屏都能用。
4. 行内：名称、类型徽标、描述（单行省略，hover 出完整）、备注（点击进入编辑，失焦保存）、开关（`role="switch"`）、删除。
5. 变更：本地立即生效（乐观更新）+ 200ms 防抖写 Host；失败回滚并在面板底部显示一行错误。
6. 刷新页面：从 Host 读回本会话配置；切换会话：读到各自配置。

## E. 实施顺序

1. Host：storage domain + `/sessionskill/*` 路由 + provider 代理（先不接 UI，用 curl 验证）。
2. Client：面板骨架（折叠/展开、拉 catalog、渲染列表）。
3. 拖拽 + 行内编辑 + 防抖保存。
4. 过滤生效验证：关掉 `project-dialogue` → 新一轮请求的 skill 目录里没有它。
5. 单测（纯逻辑：合并、拖拽归约、frontmatter/metadata → tags、过滤规则），`node --test`。
6. 安装到 desktop profile → 刷新 Web GUI 实测 → UI/UX 子代理走查 → 修问题 → commit。

## F. 不做（本轮）

- 导入/导出 JSON、快照模式、批量操作、registry（非文件系统）来源的写回。
- 窄屏（<768px）专门适配：跟随宿主 composer 宽度即可。

## G. 风险与回退

| 风险 | 回退 |
|---|---|
| `webServer.register()` 在本 profile 未挂载 | 已核对：`shell.bottom`/`/plugins` 都在用 WebServer，若真缺则退回"只用 Remote，不做自定义路由" |
| provider 代理破坏 `skill` 工具 | 代理原样透传 `get()`；单测覆盖 name 透传与 scope 清空 |
| storage-domain 被其他插件占规 | 域名 `session_skill_config` 唯一；open 失败只影响持久化，面板仍可用内存态 |
