# 外部 Skill 托管与导入 — 设计文档

状态：待实现
日期：2026-12-02
相关：skill_assistant 插件（Host + Client 半边）

---

## 1. 背景与目标

现状：面板左侧「全部 skill」来自 `ctx.skills.snapshot()`，即 DSH 内置扫描器
（`@deepseek-ai/dsh-skill-filesystem`）对**固定根目录**的扫描结果：

- 项目级：`<项目>/.dsh/skills/`、`<项目>/.agents/skills/`
- 用户级：`~/.dsh/skills/`、`~/.agents/skills/`
- bundled：内置

每个 skill = 一个目录含 `SKILL.md`，或扁平 `<name>.md`。

问题：
1. 用户无法通过面板**导入任意位置**的自定义 skill；必须知道并手动把文件搬进上述目录。
2. 把文件/文件夹拖进窗口，会被宿主全局 file-drag 插件接管，弹出上传遮罩并卡住。
3. 无删除入口。

目标（用户确认的方案 A）：
- 面板支持**从系统拖入**文件夹或 `SKILL.md`，**复制托管**到插件自己的数据目录。
- 采用**复制托管**而非原地引用：用户移动/删除原始文件不影响已导入的 skill。
- 维护一份**索引**（托管 skill 的绝对路径清单），启动时读取，列出已导入的 skill。
- 增加**删除**功能：从面板移除已导入的外部 skill（删托管副本 + 索引记录）。
- 导入的 skill 必须**真正可用**：出现在面板、可加入本会话、模型可加载、本插件的「关闭」开关对其生效。

## 2. 关键设计决策

### 2.1 路线 A：自定义 Skill Provider（而非仅列表展示）

要让外部 skill「真正可用」，必须进入 DSH 的 `ctx.skills` 注册表。本插件已掌握 provider 契约
（`@deepseek-ai/dsh-skill` 源码确认）：

- `provider.list(options)` → 返回 `candidate[]`（或 `{candidates, complete}`）。每个 candidate 必备：
  `name`(kebab-case)、`description`(非空)、`invocation`、`source`(string)、`rank`(finite number)、
  `provider`(**必须等于注册名**)；可选 `path`、`whenToUse`、`locator`。
- `provider.get(candidate, options)` → 返回完整 definition：`name/description/content(正文,string)`、
  `invocation/source/provider`；可选 `path/whenToUse`。
- `registerProvider(create)` 通过 `this.layers.effect(this.ctx, ...)` 落到 `scopeOf(this.ctx)` 决定的层。

实现一个名为 `skill-assistant-external` 的 provider：
- `list()`：扫描托管目录下每个 skill 的 `SKILL.md`，解析 frontmatter，构造 candidate。
- `get(candidate)`：读取对应 `SKILL.md` 全文，返回 definition（`content` = 正文）。
- `rank`：使用比 filesystem（rank 100）略大的值（外部 skill 不覆盖同名内置，冲突时内置优先；
  具体 rank 见 2.5）。

### 2.2 复制托管 + 索引

- **托管目录**：`<dshHome>/skill-assistant/external/<skillName>/`
  - `dshHome` 默认 `~/.dsh`（与 DSH 一致；`C:\Users\admin\.dsh`）。
  - 每个 skill 一个子目录，内含 `SKILL.md` 及其附属资源文件（拖文件夹时整体复制）。
- **索引**：通过现有 `storageDomain`（`session_skill_config` 域）新增一张表
  `externalSkills`：`name → { name, dir, sourcePath, importedAt }`。
  - 选择 storageDomain 而非裸文件：复用既有持久化、原子写、schema 校验。
  - 「绝对地址」即 `dir`（托管目录绝对路径）。
  - 启动时 `domain.table('externalSkills')` 全量读出 → provider 用于 `list()`。
- **冲突策略**：若导入的 name 与已有内置/外部重名：
  - 外部之间重名：拒绝导入，提示「已存在同名 skill」。
  - 与内置重名：允许导入但以导入副本为准？→ **不覆盖内置**，外部 rank 更高（数字更大）会被内置压制，
    在面板标记为「与内置同名，暂不生效」。简化：导入前查 registry，重名直接拒绝并提示，避免歧义。

### 2.3 导入流程（拖入 → 托管）

1. 客户端捕获 `drop`，用 `DataTransferItem.webkitGetAsEntry()` 判断文件夹/文件，
   递归收集文件内容（`File` → `ArrayBuffer`），**不上传二进制流**，改为读取为 base64/文本后
   `POST /sessionskill/external/import`（JSON）。
   - 文件夹：保留相对路径结构（`SKILL.md` + 附属文件）。
   - 单个 `SKILL.md`/`.md`：name 取 frontmatter `name` 或文件名。
2. Host 侧 `/external/import` 处理器：
   - 校验 name（kebab）、`SKILL.md` 存在且 frontmatter 有 `description`。
   - 在托管目录写入 `external/<name>/...`（先写临时目录再原子 rename）。
   - 写 `externalSkills` 表。
   - `invalidateCatalog()` 让 provider 重新收集。
3. 客户端刷新 catalog，新 skill 出现在「全部 skill」，可拖入本会话。

> 传输方式：Web 端无 Node fs 访问，拖入的 `File` 只能读出内容。用 JSON + base64 承载单文件
> （上限沿用 readBody 512KiB，可提高到 2MiB 以容纳带资源的 skill；或分文件多次提交）。

### 2.4 删除流程

- 面板每个「已导入的外部 skill」行提供删除按钮（仅外部 skill 显示）。
- `POST /sessionskill/external/remove` { name }：
  - 删除托管目录 `external/<name>/`（递归）。
  - 删除 `externalSkills` 表记录。
  - `invalidateCatalog()`。
  - 若该 skill 已被某会话加入清单，配置里保留（变 missing 行），不静默改动用户清单。

### 2.5 与「关闭开关」的关系

外部 skill 进入 registry 后是正式条目；现有代理 provider（rank 1，注册在**每个 agent 的 scope 层**）
会按会话配置把它标记 `modelInvocable=false` 从而隐藏。因此关闭开关对导入的 skill 天然生效，
无需额外逻辑。注意 rank 关系：
- 代理 provider：rank 1（最优先，用于「隐藏/覆盖」）。
- 内置 filesystem：rank 100。
- **外部 provider：rank 50**（低于 filesystem 的压制优先级？需裁决）。

> 裁决：外部 skill 与 filesystem 通常不同名，rank 只影响同名冲突。为避免外部 skill 意外顶掉同名
> 内置 skill，外部 rank 取 **150（大于 filesystem 的 100，数字越大越靠后/越弱）**，即内置优先。
> 同一 skill 名若只存在于外部，则正常运行，不受 rank 影响。

### 2.6 拖拽事件与宿主的冲突（体验修复）

宿主 `@deepseek-ai/dsh-client-ui-file-drag` 在 window 级监听 `dragover/drop`，把整窗当上传区。
本面板：
- 面板容器与两个列表列，在 `onDragOver/onDrop` 里**先 `event.preventDefault()` + `stopPropagation()`**，
  且当 `dataTransfer.types` 含 `Files` 时执行「导入」分支（而非内部排序），阻止冒泡到宿主，避免弹上传遮罩。
- 需要在宿主监听**之前**拦截：于面板容器最外层用**冒泡阶段 capture**？宿主监听在 window（冒泡末尾），
  面板内部 `stopPropagation()` 可阻止其到达 window。可行。

## 3. 涉及文件与改动

### Host（index.js）
- `inject` 增加所需服务（`skills` 已有；新增对文件写入无额外服务，用 `node:fs`）。
- 新增 `externalSkillProvider`（list/get）。
- `registerProvider` 注册外部 provider（与代理 provider 并列）。
- storageDomain spec 增加表 `externalSkills`。
- 新增路由：`external/import`、`external/remove`、`external/list`（调试）。
- `invalidateCatalog()` 在导入/删除后调用。

### 纯逻辑（lib/core.js）
- `parseSkillFrontmatter(text)`：解析 SKILL.md 的 frontmatter（name/description/whenToUse/metadata）。
- `sanitizeExternalMeta(...)`、`externalCandidate(...)`、`buildExternalDefinition(...)`。
- `isExternalName`、`validateImportPayload`。
- 保持纯函数，便于 node:test。

### Client（client.js，由 build-client.mjs 内联 core）
- 拖入导入 UI：面板容器捕获 `Files` 类型的 drop → 读文件 → POST import → 刷新。
- 已导入外部 skill 行增加「删除」入口 → POST remove → 刷新。
- 拦截 `dragover/drop` 防宿主上传遮罩。

### 测试
- `test/core.test.js` 增加：frontmatter 解析、candidate/definition 构造、导入载荷校验。
- `test/external.test.js`（新增，集成层 Host 逻辑抽成可测纯函数优先）：
  - 导入→托管目录落盘→provider.list 返回该 skill→provider.get 返回正文。
  - 删除→目录移除→list 不再返回。
- `test/client-inline.test.js` 保持通过（重新生成 client.js）。

## 4. API 契约（新增路由）

### POST `/sessionskill/external/import`
请求：
```json
{
  "skill": {
    "name": "my-skill",            // 可选，缺省取 frontmatter/SKILL.md 所在目录名
    "files": [
      { "path": "SKILL.md", "contentBase64": "..." },
      { "path": "assets/a.txt", "contentBase64": "..." }
    ]
  }
}
```
响应：`{ ok: true, name, dir }` 或 `{ ok:false, error }`（400 语义错误）。

### POST `/sessionskill/external/remove`
请求：`{ "name": "my-skill" }`
响应：`{ ok: true }`

### GET `/sessionskill/external/list`（调试）
响应：`{ skills: [{ name, dir, importedAt }] }`

## 5. 安全与边界

- skill 名严格 kebab-case；托管目录路径必须落在 `external/` 下（防目录穿越，`path.resolve` 校验前缀）。
- `contentBase64` 单文件上限（默认 2MiB），整包上限（默认 8MiB），超限拒绝。
- 导入的文件路径禁止 `..`、绝对路径、驱动符。
- 删除只删 `external/<name>` 且 name 合法且存在于索引。
- 模型加载正文时，`get()` 只读托管目录内的 `SKILL.md`。

## 6. 未做 / 后续

- 版本升级/重新导入同 name：暂定拒绝（需先删）。后续可加「覆盖」。
- 外部 skill 的 `resourceBase`（附属资源相对路径）解析在 v1 仅支持正文 + 同目录静态资源文本；
  二进制资源（图片）暂不保证被模型使用。
- 导入进度条、多文件选择对话框（v1 只做拖拽）。

## 7. 验收标准

1. 把含 `SKILL.md` 的文件夹拖到面板 → 提示导入成功，出现在「全部 skill」。
2. 拖单个 `SKILL.md` 文件 → 同上。
3. 拖入时**不再**弹出宿主上传遮罩、不卡住。
4. 新导入 skill 可拖入「本会话」，模型 `skill <name>` 可加载其正文。
5. 该会话关闭该 skill 后，模型侧目录隐藏、`skill <name>` 不可用（复用现有开关逻辑）。
6. 面板删除外部 skill → 从「全部 skill」与托管目录消失；已加入清单的会话显示 missing 行。
7. 重启 DSH 后，已导入的外部 skill 仍在（索引从 storageDomain 恢复）。
