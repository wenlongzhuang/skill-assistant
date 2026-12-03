# Skill Assistant UI 开发文档

## 1. 项目概述

构建一个拖拽式 Skill Manager，解决海量 skill 记忆/使用问题。

## 2. 环境要求

| 组件 | 最低要求 | 推荐配置 |
|---|---|---|
| **DSH 版本** | v0.2.x | v0.2.2-rc.5 |
| **Node.js** | v18+ | v24.x (DSH 自带) |
| **Electron** | Desktop 包 | v28+ |
| **框架** | React 18 | Vite 5 + TS 5 |

## 3. 项目目录结构

```
skill_assistant/
├─ src/
│  ├─ components/           # React 组件
│  ├─ hooks/                # 自定义 Hooks
│  ├─ utils/                # 工具函数
│  ├─ styles/
│  └─ index.ts              # 插件入口
├─ package.json
├─ tsconfig.json
└─ vite.config.ts
```

## 4. 核心数据模型

### SkillNode
```typescript
interface SkillNode {
  id: string;              // 唯一 ID
  name: string;            // 斜杠触发名
  type: string;            // 分类
  description: string;     // 简短描述
  tags: string[];          // 标签列表
  note: string;            // 用户备注
  enabled: boolean;        // 当前会话是否启用
  source: 'filesystem' | 'registry';
  path: string;            // 实际文件路径
  disabledModelInvocation: boolean;
}
```

### SessionSkillConfig
```typescript
interface SessionSkillConfig {
  sessionId: string;
  skills: SkillNode[];
  lastUpdated: number;
}
```

## 5. 必备依赖

```json
{
  "dependencies": {
    "react": "^18.2.0",
    "react-dom": "^18.2.0"
  },
  "devDependencies": {
    "vite": "^5.0.0",
    "@vitejs/plugin-react": "^4.0.0",
    "typescript": "^5.0.0",
    "@types/react": "^18.0.0"
  }
}
```

## 6. 关键 API

### 读取 skill 目录
```typescript
import { fs } from '@deepseek-ai/dsh-fs'
const skills = fs.readdirSync('.agents/skills')
```

### 持久化配置
```typescript
import { Config } from 'cordis'
await Config.set('sessionSkillConfig', { sessionId, skills })
```

## 7. 开发步骤

1. 初始化项目：`npm init -y && pnpm add ...`
2. 配置 Cordis 插件：创建 `manifest.yml`
3. 实现 core hooks：useSkills, useDrag, useStorage
4. 开发 UI 组件
5. 集成 DSH 侧边栏
6. 测试会话隔离功能

## 8. 验收标准

- [ ] 顶部面板可折叠
- [ ] 拖拽添加功能
- [ ] 列表显示完整信息
- [ ] 二次添加到底部
- [ ] 会话配置持久化
- [ ] 启用开关生效

## 9. 备注

- 目标目录 `D:\项目开发\skill_assistant\Docs` 当前访问受限
- 设计方案已保存在工作区 `./skill_assistant_ui_design.md`