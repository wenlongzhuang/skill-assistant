# Skill Assistant UI 设计方案

## 项目概述
为解决海量 skill 记忆/使用问题，构建一个 **拖拽式 Skill Manager UI**，支持：
- 通过拖拽将 skill 添加到 UI 列表
- 每个对话可自定义独立的 skill 集合
- 显示：名称、类型、介绍、备注、启用开关
- 二次添加复用现有 skill

## 功能模块设计

### 1. UI 架构
```
┌────────────────────────────────────────────┐
│  Skill Assistant Panel (嵌入 DSH 页面顶部) │
├────────────────────────────────────────────┤
│ [添加] [刷新] [导入] [导出]               │
├────────────────────────────────────────────┤
│ 搜索框：___________________ [🔍]          │
├────────────────────────────────────────────┤
│ 我的 Skill 列表                           │
│ ┌─────────────┬────────────────────────────────┐
│ │名称        │类型│介绍│备注│🔀 │
│ ├─────────────┼────────────────────────────────┤
│ │docx       │office│Word 文档生成│常用 │开│
│ │xlsx       │office│Excel 表格处理│常用 │关│
│ └─────────────┴────────────────────────────────┘
│                                            │
│ 添加更多 → 拖拽来自右侧目录               │
└────────────────────────────────────────────┘
```

### 2. 数据模型

#### Skill 节点定义
```typescript
interface SkillNode {
  id: string;              // 唯一 ID (name)
  name: string;            // 技能名称 (斜杠触发名)
  type: string;            // 分类：office | dsh | productivity | ...
  description: string;     // 简短描述 (来自 SKILL.md)
  tags: string[];          // 标签列表 (可选)
  note: string;            // 用户备注
  enabled: boolean;        // 当前会话是否启用
  source: 'filesystem' | 'registry'; // 来源根目录
  path: string;            // 实际文件路径 (SKILL.md)
  disabledModelInvocation: boolean; // 是否隐藏模型
}
```

#### 会话级配置
```typescript
interface SessionSkillConfig {
  sessionId: string;        // 对话唯一 ID
  skills: SkillNode[];      // 本次会话自选 skill 列表
  lastUpdated: number;      // 最后修改时间
}
```

### 3. 核心功能

| 功能 | 说明 |
|---|---|
| **拖拽添加** | 从右侧「全局 skill 目录」拖拽到「我的列表」 |
| **搜索过滤** | 关键词搜索 name/description/tags |
| **类型筛选** | 左侧树形目录，按 category 分类 |
| **启用开关** | 单个 skill 开关，控制是否参与本轮上下文 |
| **二次添加** | 已添加的 skill 再次拖拽 → 追加到列表底部 |
| **持久化** | 自动保存到浏览器 localStorage / DSH 配置 |
| **隔离机制** | 不同 session-id 保存不同配置 |

### 4. 技术实现

#### 前端
- **框架**：React (Vite) + TypeScript
- **拖拽**：`react-dnd` 或原生 HTML5 Drag & Drop API
- **状态管理**：Zustand 或 DSH 自带的 Agent 状态

#### 后端集成
- **读取 skill 目录**：使用 DSH 已暴露的 `fs` 服务遍历 `.agents/skills` 等根目录
- **获取描述**：读取每个 `SKILL.md` 的 YAML frontmatter
- **写入配置**：将 `SessionSkillConfig` 写入对应会话的 metadata 中

#### 数据持久化
```javascript
// 持久化到 DSH 配置
const config = {
  sessions: {
    'session-abc123': {
      skills: ['docx', 'xlsx'],
      updated: 1701542400000
    }
  }
}
```

### 5. 用户交互流程

1. **首次打开**：自动从所有扫描根目录加载 skill 列表
2. **添加 skill**：
   - 在「全局目录」勾选 + 点「添加」或直接拖拽
   - 或在「我的列表」中「复制」生成新条目
3. **二次添加**：
   - 选中现有 skill → 拖拽到「我的列表」→ 底部插入
   - 不会重复，只是引用同一 `id`
4. **启用/禁用**：
   - 点击开关 → 影响是否写入本轮上下文
5. **会话隔离**：
   - 每次新对话，加载上一次保存的配置
   - 手动「保存为本轮默认」或「仅本轮使用」

### 6. 可选增强

| 功能 | 说明 |
|---|---|
| **快捷指令** | `/` 触发时自动按「我的列表」筛选 |
| **导入/导出** | JSON 格式同步多个机器配置 |
| **批量操作** | 选中多个 skill 批量启用、删除、修改备注 |
| **快照模式** | 为特定任务保存「一键加载」的配置 |

## 验收标准

1. ✅ 在 DSH 页面顶部嵌入可折叠的「Skill Assistant」面板
2. ✅ 支持拖拽从全局目录添加 skill 到个人列表
3. ✅ 个人列表显示：名称、类型、介绍、备注、启用开关
4. ✅ 二次添加同一 skill → 追加底部，不复制
5. ✅ 每个对话可自定义 skill 列表，互不影响
6. ✅ 刷新页面后，配置自动恢复
7. ✅ 启用开关控制是否将 skill 注入当前对话上下文

---

*文档草稿保存于：`./skill_assistant_ui_design.md`*