// 通过运行中的 Electron（DSH_NODE_EXECUTABLE + ELECTRON_RUN_AS_NODE）读取 app.asar 内的文件。
// 沙箱下子进程不能捕获管道输出，所以脚本只返回 JSON 字符串，由调用方负责重定向到文件再读取。
import { readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

export { readFileSync, rmSync, mkdtempSync, tmpdir, join, spawnSync };

const EXE = process.env.DSH_NODE_EXECUTABLE;
const INSTALL = process.env.DSH_INSTALL_DIR;

export function resolveInstallPath(rel) {
  return `${INSTALL}/${rel}`.replace(/\\/g, '/');
}

/** 用 env 传参，避免命令行引号问题。 */
export function runNode(script, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sa-node-'));
  const outPath = join(dir, 'out.txt');
  const errPath = join(dir, 'err.txt');
  const bootstrap = `
const fs = require('node:fs');
const out = process.env.SA_OUT;
const err = process.env.SA_ERR;
(async () => {
  let text;
  try {
    text = await (async () => { ${script} })();
  } catch (e) {
    fs.writeFileSync(err, String(e && e.stack || e), 'utf8');
    process.exit(2);
  }
  fs.writeFileSync(out, typeof text === 'string' ? text : JSON.stringify(text, null, 2), 'utf8');
  process.exit(0);
})();
`;
  const res = spawnSync(EXE, ['-e', bootstrap], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SA_OUT: outPath, SA_ERR: errPath, ...env },
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore'],
    timeout: 30000,
  });
  const read = (p) => {
    try {
      return readFileSync(p, 'utf8');
    } catch {
      return '';
    }
  };
  const result = { status: res.status, stdout: read(outPath), stderr: read(errPath) };
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {}
  return result;
}
