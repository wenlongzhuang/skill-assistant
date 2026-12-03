// 一次性排查脚本：读取 asar 内文件内容到工作区（只读）。
import { writeFileSync } from 'node:fs';
import { runNode } from './asar.mjs';

const ROOT = 'C:/Users/admin/AppData/Local/Programs/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai';
const targets = process.argv.slice(2);
const out = [];
for (const rel of targets) {
  const target = rel.startsWith('ABS:') ? rel.slice(4) : `${ROOT}/${rel}`;
  const res = runNode(`const fs = require('node:fs'); return fs.readFileSync(process.env.SA_FILE, 'utf8');`, {
    SA_FILE: target,
  });
  out.push(`===== ${rel} [${res.status}] =====`);
  out.push(res.status === 0 ? res.stdout : res.stderr.slice(0, 2000));
}
writeFileSync('scripts/probe-read.txt', out.join('\n'), 'utf8');
console.log('done');
