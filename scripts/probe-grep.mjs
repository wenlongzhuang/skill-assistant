// 一次性排查脚本：在 asar 内按字面量搜索源码，结果写到工作区文件。
import { writeFileSync } from 'node:fs';
import { runNode } from './asar.mjs';

const ROOT = 'C:/Users/admin/AppData/Local/Programs/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai';
const [rel, term, limit = '80'] = process.argv.slice(2);
const res = runNode(
  `const fs = require('node:fs');
   const path = require('node:path');
   const [root, term, limitRaw] = [process.env.SA_ROOT, process.env.SA_TERM, Number(process.env.SA_LIMIT)];
   const hits = [];
   const walk = (dir, depth) => {
     if (depth > 8 || hits.length >= limitRaw) return;
     let entries;
     try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
     for (const e of entries) {
       if (hits.length >= limitRaw) return;
       const full = path.join(dir, e.name);
       if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'types') walk(full, depth + 1); continue; }
       if (!/\\.(js|mjs|cjs|ts|tsx|json|md)$/.test(e.name)) continue;
       let size = 0; try { size = fs.statSync(full).size; } catch { continue; }
       if (size > 2 * 1024 * 1024) continue;
       let text; try { text = fs.readFileSync(full, 'utf8'); } catch { continue; }
       if (!text.includes(term)) continue;
       const lines = text.split(/\\r?\\n/);
       for (let i = 0; i < lines.length && hits.length < limitRaw; i++) {
         if (lines[i].includes(term)) hits.push(full.replace(/^.*@deepseek-ai\\//, '') + ':' + (i + 1) + ': ' + lines[i].trim().slice(0, 240));
       }
     }
   };
   walk(root, 0);
   return hits.join('\\n') || '(no hits)';`,
  { SA_ROOT: `${ROOT}/${rel}`, SA_TERM: term, SA_LIMIT: limit },
);
writeFileSync('scripts/probe-grep.txt', res.status === 0 ? res.stdout : `[${res.status}] ${res.stderr.slice(0, 3000)}`, 'utf8');
console.log('done');
