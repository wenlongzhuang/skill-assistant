// 一次性排查脚本：把 asar 内某个目录的清单写进工作区文件。
import { writeFileSync } from 'node:fs';
import { runNode, resolveInstallPath } from './asar.mjs';

const targets = process.argv.slice(2);
const lines = [];
for (const rel of targets) {
  const target = rel.startsWith('ABS:') ? rel.slice(4) : resolveInstallPath(rel);
  const res = runNode(
    `const fs = require('node:fs');
     const dir = process.env.SA_DIR;
     return fs.readdirSync(dir).map((n) => {
       let t = 'f';
       try { if (fs.statSync(dir + '/' + n).isDirectory()) t = 'd'; } catch {}
       return t + '\\t' + n;
     }).join('\\n');`,
    { SA_DIR: target.replace(/\\/g, '/') },
  );
  lines.push(`### ${target}${res.status !== 0 ? ' [failed ' + res.status + '] ' + res.stderr.slice(0, 500) : ''}`);
  lines.push(res.stdout);
}
writeFileSync('scripts/probe-output.txt', lines.join('\n'), 'utf8');
console.log('done');
