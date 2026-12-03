#!/usr/bin/env node
/**
 * 生成 client.js：把 lib/core.js 的纯函数内联进浏览器半边。
 *
 * 为什么需要它：DSH 的 Web 插件以「懒加载 CJS 工厂」形式投递（执行文件只注册
 * `window.__ModuleLoader__.load` 工厂），浏览器模块加载器**不支持顶层 ESM import**。
 * client.js 若写 `import ... from './lib/core.js'`，运行时抛
 * `SyntaxError: Cannot use import statement outside a module`，整个模块加载失败、UI 不渲染。
 *
 * 解法：core.js 仍是唯一源码；本脚本把 core.js 去掉 `export` 后作为内联块嵌入 client.js
 * 顶部（位于 `__ModuleLoader__.load` 之前，工厂 materialize 时可闭包访问）。测试
 * （test/client-inline.test.js）会校验 client.js 的内联块与 core.js 一致，防止漂移。
 *
 * 用法：node scripts/build-client.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

export const BANNER = '/* ==== 内联自 lib/core.js（纯函数，无副作用）——为避免顶层 ESM import 在 Web 模块加载器下的语法错误，客户端直接内联这些函数。改动请改 lib/core.js 后重新生成。 ==== */';
export const FENCE = '/* ==== core.js 内联结束 ==== */';

/** 把 core.js 转成可内联的普通脚本块（去掉 ESM `export`）。 */
export function inlineCore(coreSource) {
  return coreSource.replace(/^export\s+(function|const|let|class)\s/gm, '$1 ');
}

/**
 * 计算期望的 client.js 内容：把 client.js 中的内联块替换为 inlineCore(core) 的结果。
 * @param {string} clientSource 当前 client.js（含或含占位/旧内联块）
 * @param {string} coreSource lib/core.js
 * @returns {string}
 */
export function composeClient(clientSource, coreSource) {
  const block = `${BANNER}\n${inlineCore(coreSource)}\n${FENCE}`;
  const start = clientSource.indexOf(BANNER);
  const end = clientSource.indexOf(FENCE);
  if (start >= 0 && end > start) {
    const endFull = end + FENCE.length;
    return clientSource.slice(0, start) + block + clientSource.slice(endFull);
  }
  // 首次生成：把旧式顶层 import 块替换为内联块
  const START = 'import {\n  ACTIVE_TTL_MS,';
  const END = "} from './lib/core.js';";
  const si = clientSource.indexOf(START);
  const ei = clientSource.indexOf(END);
  if (si < 0 || ei < 0 || ei < si) throw new Error('client.js 缺少可替换的 import 块或内联块');
  return clientSource.slice(0, si) + block + clientSource.slice(ei + END.length);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const corePath = join(root, 'lib', 'core.js');
  const clientPath = join(root, 'client.js');
  const core = readFileSync(corePath, 'utf8');
  const client = readFileSync(clientPath, 'utf8');
  const next = composeClient(client, core);
  if (next === client) {
    console.log('client.js 已是最新，无需改动。');
  } else {
    writeFileSync(clientPath, next);
    console.log('已重新生成 client.js（内联 lib/core.js）。size=', next.length);
  }
}
