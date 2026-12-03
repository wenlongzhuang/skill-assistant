# Skill Assistant UI 开发方案（最小可执行版）

> 对应需求：`Docs/DEVELOPMENT_GUIDELINES.md`、`Docs/skill_assistant_ui_design.md`
> 目标 DSH 版本：v0.2.2-rc.5（Desktop，profile=`desktop`）

## 0. 结论先行：文档里的部分写法在真实环境不成立

文档是设计意图，不是可直接照抄的 API。按本机 DSH 源码核对后，需要改的地方：

| 文档写法 | 实际情况 | 本方案采用 |
|---|---|---|
| `import { fs } from '@deepseek-ai/dsh-fs'` 后 `fs.readdirSync('.agents/skills')` | `dsh-fs` 是 Host 服务（`ctx.fs`），不是可导入的工具库；且 skill 根目录有 5 处、优先级不同 | Host 用 `ctx.skills.list()` / `ctx.skills.get()` 读 DSH 已合并的 skill 目录 |
| `import { Config } from 'cordis'` 后 `Config.set(...)` | 无此 API；插件配置写入必须走 `ctx.fiber.entry + ctx.get('configEditor').edit()` | 会话级数据用 `ctx.storageDomain`（KV + schema 校验 + 变更事件） |
| 拖拽直接用 `react-dnd` + Vite 构建 | Web 端插件是「lazy CJS factory + `window.__ModuleLoader__`」，没有 Vite/JSX 运行时 | 纯 JS（`React.createElement`）+ 手写打包脚本，零构建依赖 |
| 读 `.agents/skills` 文件夹填 `type`/`tags` | SKILL.md frontmatter 只有 `name`/`description`/`whenToUse`/`metadata`/两个 invocation 开关 | 分类取 `source`（project/user/bundled…），标签取 `metadata` 里显式声明的字段 |
| （未提）开关如何影响上下文 | 没有"按会话注入 skill"的官方 API | 开关 = **可见性**：关闭的 skill 从本会话的 skill 目录与 `/` 菜单中隐藏，模型也无从加载 |

## 1. 目标与验收映射

| 验收项 | 实现方式 |
|---|---|
| 顶部面板可折叠 | 注册到 `conversation.composer.dock`（输入框上方），点击头部折叠/展开，状态按会话记忆 |
| 拖拽添加 | 面板内左右两栏：左「全部 Skill 库」、右「本会话」。原生 HTML5 DnD，把左栏条目拖进右栏即添加 |
| 列表显示完整信息 | 名称 / 分类 / 介绍 / 备注（可编辑）/ 启用开关 / 删除 |
| 二次添加到底部 | 已存在同名条目时，把该条目**移动**到列表底部并高亮提示，不产生重复项 |
| 会话配置持久化 | `sessionSkillConfig` 域，按 `sessionId` 存 `{ skills, lastUpdated }`，刷新后恢复 |
| 启用开关生效 | 关闭的 skill 从 `skills/list`（模型目录 + `/` 菜单）中过滤掉，Host 侧生效 |

## 2. 架构

```
skill_assistant (bundle)
├─ package.json          dsh.bundle.patch + dsh.client
├─ cordis.patch.yml      insert 一行 host 插件
├─ index.js              Host：skill 目录扫描 → /sessionskill/* 路由 + skill 过滤
├─ client.js             Client：__ModuleLoader__ factory → React 面板
├─ locale/{zh,en}.json   界面文案 + meta 元数据
├─ icon.svg / docs/DETAIL.md
└─ test/                 node:test 单测（不依赖 DSH 运行时）
```

Client ↔ Host 通道：**Web 插件包没有动态 RPC**（`ctx.remote` 只能拿内置远程服务），
所以由 bundle 自己修一条路由：

- `GET  /sessionskill/catalog?cwd=...` → `{ skills: SkillNode[] }`（来自 `ctx.skills.snapshot()`）
- `GET  /sessionskill/config?sessionId=...` → `{ sessionId, skills, lastUpdated }`
- `POST /sessionskill/config` `{ sessionId, skills, lastUpdated }` → 校验后落盘

路径挂载：`webServer` 服务的 `get('/sessionskill/...', handler)`；Client 用
`fetch(new URL('sessionskill/catalog', location.href))` 直连同一 Host。
路由随插件 `ctx.effect` 注册/注销，卸载即失效。

## 3. 数据模型（按实现修正）

```ts
interface SkillNode {
  id: string;                 // = name（kebab-case）
  name: string;
  type: string;               // source: project-dsh | project-agents | user-dsh | user-agents | bundled | custom
  description: string;
  tags: string[];             // 来自 frontmatter metadata.tags
  note: string;               // 用户备注（仅会话配置里存在）
  enabled: boolean;
  source: 'filesystem' | 'registry';
  path: string;
  disabledModelInvocation: boolean;  // = !invocation.modelInvocable
}

interface SessionSkillConfig {
  sessionId: string;
  skills: SkillNode[];
  lastUpdated: number;
  collapsed?: boolean;        // 面板折叠状态（顺手持久化）
}
```

会话配置里只存"用户改过的东西"：`id / enabled / note / order`；名称、描述、类型在读取时
与实时目录合并，避免 skill 升级后配置里的描述过期。

## 4. 生效路径（关键设计）

Host 在 `skills/snapshot` 之后的 `skills/list` 消费点做**收窄**：

- `ctx.skills` 是 registry，`ctx.tool-skill` 和 `dsh-client-ui-skill` 都通过
  `skills/list` Remote 取目录；
- 本插件在 Host 侧包装 `ctx.skills.snapshot()`，按"当前会话"的配置过滤掉
  `enabled:false` 与"未加入本会话清单"的 skill；
- 当前会话由 `agent/created` → `agent.ctx` 上的一次 `ctx.skills.snapshot` 调用上下文识别，
  找不到会话身份时**不过滤**（绝不因为配置读不到就把 skill 关掉）。

> 风险：过滤依赖 skill 查询时能否拿到 sessionId。方案 A：Host 在 `agent/created`
> 时用 `agent.sessionId` 建立 `scope→config` 映射，并在 `agent.ctx` 上覆盖一个
> 带会话身份的 `skills` 代理。这是本方案里唯一需要真机验证的点，第 1 步先做
> 原型验证；不可行则退化为**仅 UI 层过滤**（`/` 菜单看不到、模型目录仍可见），并在交付说明里写清。

## 5. 实施步骤（每步可独立验证）

1. **骨架**：package.json / patch / locale / icon / docs，`plugin_manager install_bundle` 能装上、能启用、无报错。
2. **Host 目录扫描**：`/sessionskill/catalog` 返回本机真实 skill 列表（当前 profile 有 `project-dialogue`、`office` 等），curl 能取到 JSON。
3. **Client 面板**：注册到 `conversation.composer.dock`，可折叠，能拉到目录并渲染列表。
4. **拖拽**：左右两栏 DnD，二次添加移动到底部，删除、备注、开关。
5. **持久化**：`sessionSkillConfig` 域读写，刷新后恢复；会话之间互不影响。
6. **开关生效**：第 4 节过滤逻辑，实测关闭一个 skill 后模型目录/`/` 菜单中不可见。
7. **测试**：纯逻辑（frontmatter 解析、配置合并、过滤、DnD 归约）用 `node --test` 覆盖；UI 用真机验证。
8. **UI/UX 走查**：一个子代理按"可发现性 / 主流程 / 反馈 / 视觉一致性"评审，修掉实证问题。
9. **提交**：`git add` + commit，附验证结论。

## 6. 非目标（本轮不做）

- 快照模式、导入/导出、批量操作（设计文档里的"可选增强"）——先不做，UI 预留按钮位不实现。
- registry 来源 skill（非文件系统 provider）的备注编辑只做会话级，不写回 skill 文件。
- 移动端布局：只保证 768px 以上正常，窄屏跟随宿主的 composer 宽度。

## 7. 验收标准

- [ ] `plugin_manager list_plugins` 显示插件，启用状态无 `failed`
- [ ] 输入框上方出现可折叠面板，折叠状态刷新后保持
- [ ] 左栏列出本机全部 skill，可拖到右栏添加，二次添加移到底部
- [ ] 备注可编辑、开关可切换、条目可删除
- [ ] 刷新页面后本会话配置恢复；新会话为独立配置
- [ ] 关闭某 skill 后，该 skill 不再出现在本会话的目录/`/` 菜单中
- [ ] `node --test test/` 全绿
