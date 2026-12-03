# skill-assistant 版本记录点

用途：记录可回退的「成功版本」基线，避免反复改动后丢失可用状态。回退前先看本文档确认目标版本。

---

## ✅ 当前推荐基线：skill-assistant-good-v3

- **标签**：`skill-assistant-good-v3`
- **提交**：`9d597d8`
- **状态**：UI 正常 + 导入可用。**下次要退回"成功版本"，优先回退到这里。**

包含特性：
- 挂件挂载 `conversation.composer.dock`（输入框上方整宽 dock），面板 `position:absolute` 居中（`left:50% + translateX(-50%)`）——**全屏/非全屏位置都正常**（纯 CSS，无 JS 算坐标）。
- 挂件只显示「技能栏」文字 + 绿色边框（去掉了圆点、计数角标）。
- **默认收起**（`emptyConfig.collapsed = true`），点「技能栏」才展开。
- 导入：**浏览器原生多选文件**（`<input type="file" multiple accept=".md">`），可看文件、可多选，不触发 Electron 拖拽权限；导入走 Host `external/import`，托管到 `~/.dsh/skill-assistant/external/`。
- 外部 skill 支持：导入/显示/删除、关闭开关生效、index.json 持久化。

### 回退命令
```bash
# 只回退浏览器半边（UI）到该版本
git checkout skill-assistant-good-v3 -- skill_assistant/client.js

# 或整体查看该版本全部文件
git checkout skill-assistant-good-v3 -- skill_assistant/
```
回退后需**整机重启 DSH Desktop** 才能让前端生效（bundle 热重载不刷新前端 rev）。

---

## 历史关键版本（供追溯，不建议直接回退到旧的问题版本）

| 标签/提交 | 说明 | 可否作基线 |
|---|---|---|
| `skill-assistant-baseline-v2` (`4f2de4a`) | 挂件简化成「技能栏」+绿框，但导入还是原生选文件夹、且默认展开未修 | 起步基线（已被 v3 取代） |
| `e94bead` | 第一版面板**居中定位正常**的形态（拖入导入、蓝胶囊）；定位正确但导入是拖拽(有权限问题) | 定位参考 |
| `2cafbdb` | 改原生文件夹选择器 pick-import；面板 `left:0` 贴左 | 否 |
| `a35cdf8` | 浏览器多选文件导入成功，但**挂载 input.left + fixed 定位 → 弹窗偏移** | 仅导入代码可参考 |
| `db0e5e4` | 修默认收起（emptyConfig.collapsed=true）+ 回归测试 | 已并入 v3 |
| ~~`a35cdf8` 之后到 `29fda74`/`94143b1`/`4f2de4a` 之间的 fixed+JS 坐标尝试~~ | 弹窗偏右/塌底，均为**问题版本，勿回退** | 否 |

---

## 重要经验（避免重蹈覆辙）

1. **定位只用 CSS + 整宽 dock**：`composer.dock` 是整宽容器，面板 `absolute + left:50% + translateX(-50%)` 居中，全屏/非全屏都准。
2. **绝不要把挂件塞进 `conversation.input.left`（很窄）+ `position:fixed` + JS 算坐标**——class 被混淆、选错祖先、resize 不更新，会导致偏右/塌底。
3. **默认收起改 `emptyConfig` 的 `collapsed` 默认值**（数据源头），只改前端 `open` 初始值无效。
4. **前端改动需整机重启** DSH Desktop 才生效，`set_bundle` 热重载不刷新前端 bundle rev。
5. **客户端的 core 逻辑是内联的**（`client.js` 内联 `lib/core.js`），改 core 后必须运行 `node scripts/build-client.mjs` 重新生成，且 `test/client-inline.test.js` 校验一致性。

---

## 新增记录点的方法
```bash
git tag -f skill-assistant-good-vN HEAD
# 并在本文件追加一节说明该版本特性
```
