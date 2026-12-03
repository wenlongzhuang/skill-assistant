/**
 * 校验 client.js 已正确内联 lib/core.js，且不含顶层 ESM import/export。
 *
 * 背景：DSH Web 模块加载器不支持顶层 import；若 client.js 残留顶层 import，
 * 浏览器会抛 `Cannot use import statement outside a module` 导致 UI 不渲染。
 * 本测试锁死「client.js 内联块 === lib/core.js（去 export）」这一不变量。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { composeClient, inlineCore, BANNER, FENCE } from '../scripts/build-client.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const core = readFileSync(join(root, 'lib', 'core.js'), 'utf8');
const client = readFileSync(join(root, 'client.js'), 'utf8');

// 1) 不得有顶层 import/export 语句（行首）
assert.equal(/^\s*import\s/m.test(client), false, 'client.js 不得含顶层 import 语句');
assert.equal(/^\s*export\s/m.test(client), false, 'client.js 不得含顶层 export 语句');

// 2) 必须包含内联块边界
assert.ok(client.includes(BANNER), 'client.js 缺少内联块起始标记');
assert.ok(client.includes(FENCE), 'client.js 缺少内联块结束标记');

// 3) 内联块内容必须与 core.js 去 export 后一致
const start = client.indexOf(BANNER) + BANNER.length;
const end = client.indexOf(FENCE);
assert.ok(start > 0 && end > start, '内联块边界顺序异常');
const inlined = client.slice(start, end).trim();
assert.equal(inlined, inlineCore(core).trim(), 'client.js 的内联块与 lib/core.js 不一致，请运行 node scripts/build-client.mjs');

// 4) composeClient 幂等：再生成一次不变
assert.equal(composeClient(client, core), client, 'composeClient 对已生成的 client.js 应幂等');

console.log('client-inline.test.js: OK');
