// 一次性读取 asar 内文件并只输出包含匹配串的行（避免大文件刷屏）。
import { writeFileSync } from 'node:fs';
import { runNode } from './asar.mjs';

const ROOT = 'C:/Users/admin/AppData/Local/Programs/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai';
const [rel, term, before = '2', after = '8'] = process.argv.slice(2);
const res = runNode(
  `const fs = require('node:fs');
   const text = fs.readFileSync(process.env.SA_FILE, 'utf8');
   const term = process.env.SA_TERM;
   const b = Number(process.env.SA_BEFORE), a = Number(process.env.SA_AFTER);
   const lines = text.split(/\\r?\\n/);
   const out = [];
   for (let i = 0; i < lines.length; i++) {
     if (!lines[i].includes(term)) continue;
     out.push('--- line ' + (i + 1));
     out.push(...lines.slice(Math.max(0, i - b), Math.min(lines.length, i + a + 1)));
   }
   return out.join('\\n') || '(no match)';`,
  { SA_FILE: `${ROOT}/${rel}`, SA_TERM: term, SA_BEFORE: before, SA_AFTER: after },
);
writeFileSync('scripts/probe-context.txt', res.status === 0 ? res.stdout : `[${res.status}] ${res.stderr.slice(0, 2000)}`, 'utf8');
console.log('done');
