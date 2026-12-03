/**
 * Skill Assistant — Host 半边。
 *
 * 职责：
 * 1. 用 storage domain 持久化「每个会话的 skill 清单」；
 * 2. 给浏览器半边提供 /sessionskill/* 的 HTTP 路由（目录、配置、活跃会话上报）；
 * 3. 在 skill 注册表里注册一个 rank 最低的 provider，按「活跃会话」的配置收窄目录，
 *    使被关闭的 skill 既不进模型目录、也无法被 `skill` 工具加载、也不出现在 `/` 菜单里。
 *
 * 为什么自己修路由：Web 插件包没有动态 RPC，`ctx.remote` 只能调用内置远程服务。
 * 为什么用 provider 代理：`ctx.skills` 的 layers 合并规则是「最内层同名覆盖外层」，
 * 一个注册在全局层、rank 更小的同名 provider 会压过 filesystem provider，
 * 而它内部仍把 `get()` 交回原注册表（scope 置空，避免读到自己的层）。
 */

import { existsSync, promises as fsp } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';

import {
  ACTIVE_TTL_MS,
  EXTERNAL_PROVIDER,
  catalogEntry,
  externalCandidate,
  externalDefinition,
  hiddenNames,
  matchAgentSession,
  parseSkillFrontmatter,
  proxyCandidate,
  rememberScope,
  sanitizeConfig,
  sessionOfScope,
  shouldFilterFor,
  toWireConfig,
  validateImportPayload,
} from './lib/core.js';

export const name = 'skill-assistant';

/** 只依赖可选服务：profile 缺少任何一个时插件保持非激活状态，而不是抛错。 */
export const inject = ['skills', 'storageDomain', 'agents'];

/** 路由前缀（Web 插件包按包名挂 /plugins，这里自己占一段命名空间）。 */
const ROUTE_PREFIX = '/sessionskill';

/** 浏览器是从 `/plugins/<包名>/client.js` 加载的，面板路由也接受同前缀，
 * 这样放在 app.asar 里的安装也能用相对 URL 同时访问到。 */
const PREFIXES = [ROUTE_PREFIX, `/plugins/${encodeURIComponent('skill-assistant')}${ROUTE_PREFIX}`];

/** 调试入口：`/sessionskill/state?sessionId=…` 只读地报告代理 provider 此刻会隐藏哪些 skill。 */
const DEBUG_STATE = { lastList: null, version: 1 };

globalThis.__SA_PROBE__ = { module: 'index.js', loadedAt: Date.now(), DEBUG_STATE };

/** 代理 provider 的名字与优先级：rank 1 小于 filesystem 的 100。 */
const PROXY_PROVIDER = 'skill-assistant';
const PROXY_RANK = 1;

/**
 * 写一个 JSON 响应。路由处理器直接持有响应所有权（webServer 的约定）。
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 */
function json(res, status, body) {
  const text = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(text);
}

/**
 * 读取并解析 JSON 请求体，上限 512 KiB。
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<any>}
 */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 512 * 1024) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length === 0 ? {} : JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (cause) {
        reject(cause);
      }
    });
    req.on('error', reject);
  });
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  const log = ctx.logger;
  /** @type {Map<string, object>} sessionId → 已规整的配置 */
  const configs = new Map();
  /** @type {Map<string, number>} sessionId → 最近一次浏览器上报时间 */
  const active = new Map();
  /** @type {Map<string, object>} sessionId → 该会话的 skill scope（agent 对象） */
  const scopes = new Map();
  let domain;
  /** 代理 provider 注册时拿到的失效能力（注册作用域内有效）。 */
  let invalidateCatalog = () => {};

  // ---- 外部 skill 托管 ---------------------------------------------------
  // 托管目录：<dshHome>/skill-assistant/external/<name>/  （dshHome 默认 ~/.dsh）
  // 索引文件：<dshHome>/skill-assistant/external/index.json —— 存放每个外部 skill 的
  // 绝对路径（dir）。每次启动读取该文件恢复列表；导入/删除时改写。用普通 JSON 文件而非
  // storageDomain，避免其异步 open / 动态建表在导入早期不可用导致索引丢失。
  /** @type {Map<string, {name: string, dir: string, importedAt: number}>} */
  const externalSkills = new Map();
  const dshHome = () => {
    const env = typeof process !== 'undefined' ? process.env?.DSH_HOME : undefined;
    return typeof env === 'string' && env !== '' ? env : join(homedir(), '.dsh');
  };
  const externalRoot = () => join(dshHome(), 'skill-assistant', 'external');
  const externalIndexPath = () => join(externalRoot(), 'index.json');

  /** 校验并返回某 name 的托管目录；非法返回 undefined（防目录穿越）。 */
  const externalDirOf = (name) => {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(typeof name === 'string' ? name : '')) return undefined;
    const root = resolve(externalRoot());
    const dir = resolve(root, name);
    if (dir !== root && !dir.startsWith(root + sep)) return undefined;
    return dir;
  };

  /** 递归读取一个绝对路径的文件树，返回 [{ path: 相对路径, buffer }]。 */
  const readDirTree = async (absRoot, relBase = '') => {
    const out = [];
    const entries = await fsp.readdir(absRoot, { withFileTypes: true });
    for (const ent of entries) {
      const abs = join(absRoot, ent.name);
      const rel = relBase === '' ? ent.name : `${relBase}/${ent.name}`;
      if (ent.isDirectory()) {
        out.push(...await readDirTree(abs, rel));
      } else if (ent.isFile()) {
        // 单文件大小上限：避免误拖超大文件。
        const st = await fsp.stat(abs);
        if (st.size > 2 * 1024 * 1024) continue;
        out.push({ path: rel, buffer: await fsp.readFile(abs) });
      }
    }
    return out;
  };

  /**
   * 把一组文件原子写入 external/<name>/，重建索引记录。files: [{ path, buffer }]。
   * 返回 {ok, name, dir} 或抛出。调用方负责重名检查与错误包裹。
   */
  const commitExternalFiles = async (name, files) => {
    const dir = externalDirOf(name);
    if (dir === undefined) throw new Error('skill 名非法');
    const tmp = `${dir}.tmp-${process.pid}-${Date.now()}`;
    await fsp.rm(tmp, { recursive: true, force: true });
    await fsp.mkdir(tmp, { recursive: true });
    for (const file of files) {
      const target = resolve(tmp, file.path);
      if (target !== resolve(tmp) && !target.startsWith(resolve(tmp) + sep)) {
        await fsp.rm(tmp, { recursive: true, force: true });
        throw new Error(`非法文件路径：${file.path}`);
      }
      await fsp.mkdir(resolve(target, '..'), { recursive: true });
      await fsp.writeFile(target, file.buffer);
    }
    await fsp.rm(dir, { recursive: true, force: true });
    await fsp.mkdir(resolve(dir, '..'), { recursive: true });
    await fsp.rename(tmp, dir);
    const meta = { name, dir, importedAt: Date.now() };
    externalSkills.set(name, meta);
    await saveExternalIndex();
    invalidateCatalog();
    return meta;
  };

  /** 从托管目录里找 SKILL.md 文本并解析出 skill 名与 description（校验用）。 */
  const inspectSkillMd = async (files) => {
    const skillMd = files.find(f => f.path === 'SKILL.md') ?? files.find(f => f.path.endsWith('/SKILL.md'));
    if (skillMd === undefined) return null;
    const text = skillMd.buffer.toString('utf8');
    const parsed = parseSkillFrontmatter(text);
    if (!parsed.ok) return null;
    return { frontmatter: parsed.frontmatter };
  };

  /** 从索引文件加载外部 skill 记录（启动时调用；失败不致命）。 */
  const loadExternalIndex = async () => {
    try {
      const text = await fsp.readFile(externalIndexPath(), 'utf8');
      const data = JSON.parse(text);
      const skills = data && typeof data.skills === 'object' && data.skills !== null ? data.skills : {};
      for (const [name, rec] of Object.entries(skills)) {
        if (rec && typeof rec.name === 'string' && typeof rec.dir === 'string') {
          externalSkills.set(rec.name, { name: rec.name, dir: rec.dir, importedAt: Number(rec.importedAt) || 0 });
        }
      }
    } catch (cause) {
      if (cause?.code !== 'ENOENT') log?.warn?.(`[skill-assistant] 读取外部 skill 索引失败：${String(cause)}`);
    }
  };

  /** 把当前外部 skill 列表写回索引文件（原子写：先写 .tmp 再 rename）。 */
  const saveExternalIndex = async () => {
    try {
      const skills = {};
      for (const [name, rec] of externalSkills) skills[name] = { name: rec.name, dir: rec.dir, importedAt: rec.importedAt };
      await fsp.mkdir(externalRoot(), { recursive: true });
      const tmp = `${externalIndexPath()}.tmp`;
      await fsp.writeFile(tmp, JSON.stringify({ version: 1, skills }, null, 2), 'utf8');
      await fsp.rename(tmp, externalIndexPath());
    } catch (cause) {
      log?.warn?.(`[skill-assistant] 写入外部 skill 索引失败：${String(cause)}`);
    }
  };

  // 启动即加载索引。
  void loadExternalIndex();

  /**
   * 把 skill 查询的 scope（据内核实现即发起查询的 agent 对象本身）解析成会话 id。
   * 依赖注入的 agents 服务；服务缺失时返回 undefined 交给上层兜底。
   * @param {unknown} scope SkillViewOptions.scope
   * @returns {string|undefined}
   */
  const agentSessionOf = (scope) => {
    if (typeof ctx.agents?.list !== 'function') return undefined;
    return matchAgentSession(ctx.agents.list(), scope);
  };

  const activeSession = () => {
    const now = Date.now();
    let newest;
    let newestAt = 0;
    for (const [sessionId, at] of active) {
      if (now - at > ACTIVE_TTL_MS) {
        active.delete(sessionId);
        continue;
      }
      if (at >= newestAt) {
        newest = sessionId;
        newestAt = at;
      }
    }
    return newest;
  };

  const touch = (sessionId) => {
    if (typeof sessionId === 'string' && sessionId !== '') active.set(sessionId, Date.now());
  };

  const configOf = async (sessionId) => {
    if (typeof sessionId !== 'string' || sessionId === '') return null;
    const cached = configs.get(sessionId);
    if (cached !== undefined) return cached;
    if (domain === undefined) return null;
    try {
      const record = domain.table('configs').get(sessionId);
      if (record === undefined) return null;
      const parsed = sanitizeConfig(record, sessionId);
      if (!parsed.ok) return null;
      configs.set(sessionId, parsed.config);
      return parsed.config;
    } catch (cause) {
      log?.warn?.(`[skill-assistant] 读取会话配置失败：${String(cause)}`);
      return null;
    }
  };

  const saveConfig = async (config) => {
    configs.set(config.sessionId, config);
    if (domain === undefined) return false;
    try {
      await domain.table('configs').put(config.sessionId, config);
      return true;
    } catch (cause) {
      log?.warn?.(`[skill-assistant] 写入会话配置失败：${String(cause)}`);
      return false;
    }
  };

  const catalogFor = async (cwd) => {
    const snapshot = await ctx.skills.snapshot({ cwd: typeof cwd === 'string' && cwd !== '' ? cwd : undefined });
    return snapshot.skills;
  };
  // ---- 1. 持久化 -------------------------------------------------------
  ctx.effect(() => {
    let closed = false;
    const spec = {
      name: 'session_skill_config',
      version: 1,
      layout: 'single',
      tables: { configs: { valueSchema: looseConfigSchema() } },
    };
    ctx.storageDomain.open(spec).then(
      (handle) => {
        if (closed) void handle.close?.();
        else domain = handle;
      },
      (cause) => {
        log?.warn?.(`[skill-assistant] 配置域不可用，面板配置将只保存在内存：${String(cause)}`);
      },
    );
    return async () => {
      closed = true;
      const handle = domain;
      domain = undefined;
      await handle?.close?.();
    };
  }, 'skill-assistant: storage domain');

  // ---- 2. HTTP 路由 ----------------------------------------------------
  //
  // 路由按服务可用性注册：webServer 可能晚于本插件激活，也可能被替换。
  const routes = {
    async catalog(req, res) {
      if (req.method !== 'GET') return json(res, 405, { error: 'method not allowed' });
      const url = new URL(req.url ?? '/', 'http://x');
      const sessionId = url.searchParams.get('sessionId') ?? '';
      touch(sessionId);
      try {
        // 缓存键 = {cwd, scope 链, revision}：要真正让代理 provider 的 list() 再跑一次，
        // 必须走注册作用域的 control.invalidate()（revision++ 并清空收集缓存）。
        // ctx.emit('skills/change') 只广播通知、不清缓存，二次 snapshot 仍命旧缓存，
        // 所以这里先失效、再冷收集，latestCatalog 才是「经过代理层过滤后」的结果。
        const cwd = url.searchParams.get('cwd') ?? undefined;
        invalidateCatalog();
        const skills = (await ctx.skills.snapshot({ cwd: typeof cwd === 'string' && cwd !== '' ? cwd : undefined })).skills;
        latestCatalog = skills;
        const config = await configOf(sessionId);
        json(res, 200, {
          sessionId,
          activeSessionId: activeSession() ?? null,
          config: config === null ? null : toWireConfig(config),
          skills: latestCatalog.map(summary => catalogEntry(summary, config)),
          loadedAt: Date.now(),
          probe: globalThis.__SA_PROBE__ ?? null,
        });
      } catch (cause) {
        json(res, 500, { error: String(cause) });
      }
    },
    async config(req, res) {
      if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
      try {
        const body = await readBody(req);
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
        const parsed = sanitizeConfig(body.config ?? body, sessionId);
        if (!parsed.ok) return json(res, 400, { error: parsed.reason });
        touch(sessionId);
        const saved = await saveConfig(parsed.config);
        // 配置变化会影响模型目录：调用 provider 的 invalidate 让下一次收集真正重跑，
        // 并清空缓存（ctx.emit('skills/change') 不会使缓存失效）。
        invalidateCatalog();
        json(res, 200, { ok: true, persisted: saved, config: toWireConfig(parsed.config) });
      } catch (cause) {
        json(res, 400, { error: String(cause) });
      }
    },
    async active(req, res) {
      const url = new URL(req.url ?? '/', 'http://x');
      let sessionId = url.searchParams.get('sessionId') ?? '';
      if (sessionId === '' && req.method === 'POST') {
        const body = await readBody(req).catch(() => ({}));
        if (typeof body.sessionId === 'string') sessionId = body.sessionId;
      }
      touch(sessionId);
      if (sessionId !== '') invalidateCatalog();
      json(res, 200, { activeSessionId: activeSession() ?? null });
    },
    /** 只读诊断：列出现有会话目录，用于排查 scope→sessionId 映射。 */
    async agents(req, res) {
      let list = [];
      try {
        if (typeof ctx.agents?.list === 'function') {
          list = ctx.agents.list().map(agent => ({
            id: typeof agent?.id === 'string' ? agent.id : null,
            sessionId: typeof agent?.session?.id === 'string' ? agent.session.id : null,
            same: agent?.id === agent?.session?.id,
          }));
        }
      } catch (cause) {
        return json(res, 500, { error: String(cause) });
      }
      json(res, 200, {
        agents: list,
        activeSessionId: activeSession() ?? null,
        activeEntries: [...active.entries()],
        scopes: [...scopes.entries()].map(([sid, scope]) => ({ sessionId: sid, scopeIsObject: scope !== null && typeof scope === 'object' })),
      });
    },
    /** 端到端诊断：以指定会话的 agent 为 scope 真实跑一次 snapshot，回报被隐藏（modelInvocable=false）的 skill。
     * 用于验证「关闭开关真的让该会话的模型目录排除该 skill」。副作用：走一次带 scope 的冷收集。 */
    async probe(req, res) {
      const url = new URL(req.url ?? '/', 'http://x');
      const sessionId = url.searchParams.get('sessionId') ?? '';
      if (typeof ctx.agents?.list !== 'function') return json(res, 500, { error: 'agents service unavailable' });
      const agent = ctx.agents.list().find(a => a?.id === sessionId || a?.session?.id === sessionId);
      if (agent === undefined) return json(res, 404, { error: 'no live agent for sessionId', sessionId });
      try {
        await configOf(sessionId);
        const cwd = url.searchParams.get('cwd') ?? undefined;
        const out = await new Promise((resolve, reject) => {
          let settled = false;
          const done = (fn, v) => { if (!settled) { settled = true; fn(v); } };
          try {
            // 用 agent.ctx 的 skills（=preset realm 的 registry，模型侧真正用的实例）收集。
            agent.ctx.inject(['skills'], (scoped) => {
              const areg = scoped.skills;
              (async () => {
                if (!Array.isArray(latestCatalog) || latestCatalog.length === 0) {
                  latestCatalog = (await ctx.skills.snapshot({ cwd })).skills;
                }
                try { areg.revision += 1; areg.collectCache?.clear?.(); } catch { /* ignore */ }
                const scopedSkills = (await areg.snapshot({ cwd, scope: agent })).skills;
                const modelVisible = scopedSkills.filter(s => s.invocation?.modelInvocable !== false).map(s => s.name);
                const hidden = scopedSkills.filter(s => s.invocation?.modelInvocable === false).map(s => s.name);
                done(resolve, { sessionId, agentId: agent.id, modelVisible, hidden });
              })().catch((e) => done(reject, e));
            });
          } catch (e) { done(reject, e); }
        });
        json(res, 200, out);
      } catch (cause) {
        json(res, 500, { error: String(cause) });
      }
    },
    async diagnostic(req, res) {
      const url = new URL(req.url ?? '/', 'http://x');
      const sessionId = url.searchParams.get('sessionId') ?? activeSession() ?? '';
      const config = await configOf(sessionId);
      json(res, 200, {
        activeSessionId: activeSession() ?? null,
        sessionId,
        config: config === null ? null : toWireConfig(config),
        lastList: DEBUG_STATE.lastList,
        probe: globalThis.__SA_PROBE__ ?? null,
      });
    },
    async state(req, res) {
      const url = new URL(req.url ?? '/', 'http://x');
      const sessionId = url.searchParams.get('sessionId') ?? activeSession() ?? '';
      const config = await configOf(sessionId);
      json(res, 200, {
        activeSessionId: activeSession() ?? null,
        sessionId,
        config: config === null ? null : toWireConfig(config),
        lastList: DEBUG_STATE.lastList,
      });
    },
    /** 调试：列出已托管的外部 skill。 */
    async 'external/list'(req, res) {
      json(res, 200, {
        skills: [...externalSkills.values()].map(meta => ({ name: meta.name, dir: meta.dir, importedAt: meta.importedAt })),
      });
    },
    /** 导入外部 skill：把拖入的文件复制托管到 external/<name>/，写索引，触发重收集。 */
    async 'external/import'(req, res) {
      if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
      let body;
      try { body = await readBody(req); } catch (cause) { return json(res, 400, { error: String(cause) }); }
      const parsed = validateImportPayload(body);
      if (!parsed.ok) return json(res, 400, { error: parsed.reason });
      const dir = externalDirOf(parsed.name);
      if (dir === undefined) return json(res, 400, { error: 'skill 名非法' });
      // 重名拒绝（需先删除）：内置/外部同名都拒绝，避免歧义。
      if (externalSkills.has(parsed.name)) return json(res, 409, { error: `已存在同名外部 skill：${parsed.name}` });
      const clash = (await ctx.skills.snapshot({})).skills.some(s => s.name === parsed.name);
      if (clash) return json(res, 409, { error: `已存在同名 skill（内置/其他来源）：${parsed.name}，请先重命名` });
      try {
        // 先写临时目录，再原子替换到最终目录，避免写一半。
        const tmp = `${dir}.tmp-${process.pid}-${Date.now()}`;
        await fsp.rm(tmp, { recursive: true, force: true });
        await fsp.mkdir(tmp, { recursive: true });
        for (const file of parsed.files) {
          const rel = file.path;
          const target = resolve(tmp, rel);
          if (target !== resolve(tmp) && !target.startsWith(resolve(tmp) + sep)) {
            await fsp.rm(tmp, { recursive: true, force: true });
            return json(res, 400, { error: `非法文件路径：${rel}` });
          }
          await fsp.mkdir(resolve(target, '..'), { recursive: true });
          await fsp.writeFile(target, Buffer.from(file.contentBase64, 'base64'));
        }
        await fsp.rm(dir, { recursive: true, force: true });
        await fsp.mkdir(resolve(dir, '..'), { recursive: true });
        await fsp.rename(tmp, dir);
        const meta = { name: parsed.name, dir, importedAt: Date.now() };
        externalSkills.set(meta.name, meta);
        await saveExternalIndex();
        invalidateCatalog();
        json(res, 200, { ok: true, name: meta.name, dir: meta.dir });
      } catch (cause) {
        json(res, 500, { error: String(cause) });
      }
    },
    /** 通过原生文件夹选择器导入：用户在系统对话框选文件夹 → 直接读盘复制托管，绕开浏览器拖拽权限。 */
    async 'external/pick-import'(req, res) {
      if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
      const picker = (typeof ctx.get === 'function' ? ctx.get('directoryPicker') : undefined) ?? ctx.directoryPicker;
      if (picker === undefined || typeof picker.capability !== 'function') {
        return json(res, 400, { error: '当前环境不支持原生文件夹选择器，请改用「打开文件夹」手动放入 ~/.dsh/skill-assistant/external/' });
      }
      let capability;
      try { capability = picker.capability(); } catch (cause) { return json(res, 500, { error: String(cause) }); }
      if (capability?.kind !== 'native' || typeof capability.pick !== 'function') {
        return json(res, 400, { error: '当前目录选择后端不支持原生选择（browse 后端不可用），请改用 HTTP 导入接口' });
      }
      let chosen;
      try {
        // native pick 内部会读 signal.aborted，必须传一个 AbortSignal（这里不主动中止）。
        const controller = new AbortController();
        chosen = await capability.pick(controller.signal);
      } catch (cause) { return json(res, 400, { error: `选择文件夹失败：${String(cause)}` }); }
      if (typeof chosen !== 'string' || chosen === '') return json(res, 200, { ok: false, cancelled: true });
      try {
        // 用户可能选了「skill 文件夹本身」或「包含若干 skill 的父目录」：
        // 若选中的文件夹自身含 SKILL.md → 导入为一个 skill；否则扫描其下的子目录各含 SKILL.md。
        const st = await fsp.stat(chosen);
        if (!st.isDirectory()) return json(res, 400, { error: '请选择一个文件夹' });
        const imported = [];
        const errors = [];
        const looksLikeSkill = async (p) => { try { return (await fsp.stat(join(p, 'SKILL.md'))).isFile(); } catch { return false; } };
        const candidates = [];
        if (await looksLikeSkill(chosen)) {
          candidates.push(chosen);
        } else {
          for (const ent of await fsp.readdir(chosen, { withFileTypes: true })) {
            if (!ent.isDirectory()) continue;
            const sub = join(chosen, ent.name);
            if (await looksLikeSkill(sub)) candidates.push(sub);
          }
        }
        if (candidates.length === 0) return json(res, 400, { error: '所选文件夹里没有 SKILL.md（每个 skill 应是含 SKILL.md 的目录）' });
        for (const skillDir of candidates) {
          try {
            const files = await readDirTree(skillDir);
            const info = await inspectSkillMd(files);
            const parentName = skillDir.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
            let name = info && typeof info.frontmatter.name === 'string' && info.frontmatter.name !== '' ? info.frontmatter.name : parentName;
            if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) { errors.push(`${parentName}: skill 名非法（需 kebab-case，建议在 SKILL.md 写 name）`); continue; }
            if (externalSkills.has(name)) { errors.push(`${name}: 已存在同名外部 skill`); continue; }
            const clash = (await ctx.skills.snapshot({})).skills.some(s => s.name === name);
            if (clash) { errors.push(`${name}: 与内置/其他来源同名`); continue; }
            // 若 files 有统一顶层目录（readDirTree 以 skillDir 为根，通常无），保持原样。
            await commitExternalFiles(name, files);
            imported.push(name);
          } catch (cause) {
            errors.push(`${skillDir}: ${String(cause)}`);
          }
        }
        json(res, 200, { ok: imported.length > 0, imported, errors });
      } catch (cause) {
        json(res, 500, { error: String(cause) });
      }
    },
    /** 删除已托管的外部 skill：删目录 + 索引记录，触发重收集。 */
    async 'external/remove'(req, res) {
      if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
      let body;
      try { body = await readBody(req); } catch (cause) { return json(res, 400, { error: String(cause) }); }
      const name = typeof body?.name === 'string' ? body.name : '';
      const dir = externalDirOf(name);
      if (dir === undefined) return json(res, 400, { error: 'skill 名非法' });
      if (!externalSkills.has(name)) return json(res, 404, { error: `未找到外部 skill：${name}` });
      try {
        await fsp.rm(dir, { recursive: true, force: true });
        externalSkills.delete(name);
        await saveExternalIndex();
        invalidateCatalog();
        json(res, 200, { ok: true });
      } catch (cause) {
        json(res, 500, { error: String(cause) });
      }
    },
  };

  ctx.inject(['webServer'], (scoped) => {
    // 防御：收窄逻辑一旦抛错，返回空数组 = 不隐藏任何 skill（fail-open）。
    const guarded = (handler) => async (req, res) => {
      try {
        await handler(req, res);
      } catch (cause) {
        log?.warn?.(`[skill-assistant] 路由失败：${String(cause)}`);
        json(res, 500, { error: String(cause) });
      }
    };
    for (const [suffix, handler] of Object.entries(routes)) {
      for (const prefix of PREFIXES) {
        scoped.effect(() => scoped.webServer.register({
          kind: 'prefix',
          path: `${prefix}/${suffix}`,
          handler: guarded(handler),
        }), `skill-assistant: ${suffix} route`);
      }
    }
  });

  // ---- 3. 目录收窄 provider -------------------------------------------
  //
  // 只覆盖「需要隐藏的那几条」，其余 skill 仍由 filesystem provider 提供：
  // 同名条目在本层 rank 1 胜出，`get()` 再把正文交回原注册表（scope 置空，
  // 避免读到本层自己）。这样即使收窄逻辑出错，受影响范围也只限于被关闭的 skill。
  //
  // 注意：provider.list() 里不能再调 ctx.skills.snapshot() —— 那会重新收集同一张
  // provider 表而把自己再调一次，形成自递归并且让缓存永远无法落地。
  // 所以「当前目录」由 HTTP 路由预热后缓存。
  let latestCatalog = [];

  const proxy = {
    name: PROXY_PROVIDER,
    async list(options = {}) {
      // 只用同步内存状态计算，绝不 await、绝不回调 ctx.skills。
      // scope = 发起本次查询的 agent；靠它精确找到「是哪个会话在看目录」，
      // 这样模型侧目录与 / 菜单收窄只作用于该会话，不波及别的会话或后台 subagent。
      const scope = options?.scope;
      // 精确解析：内核把 agent 对象本身作为 skill 查询的 scope（scopeTarget(agent, agent)），
      // 所以直接在 ctx.agents.list() 里按对象身份找到发起本次查询的 agent，取其 session.id。
      // 这是唯一可靠的 scope→sessionId 映射，多会话同时打开也准确，且不会把后台 subagent
      // 误认成用户会话（subagent 的 sessionId 没有面板配置，config 为 null → 不收窄）。
      let sessionId = agentSessionOf(scope);
      if (sessionId === undefined) {
        // 兜底：scope 不是已登记 agent（如冷收集）时，沿用「唯一活跃会话」启发式。
        sessionId = sessionOfScope(scopes, scope);
      }
      if (sessionId === undefined) {
        sessionId = rememberScope(active, scopes, scope);
      }
      const config = sessionId === undefined ? null : configs.get(sessionId) ?? null;
      const filter = shouldFilterFor(sessionId, config);
      DEBUG_STATE.lastList = {
        reason: filter ? 'filtering' : (sessionId === undefined ? 'no-scope-session' : 'nothing-hidden'),
        sessionId: sessionId ?? null,
        hasScope: scope !== null && typeof scope === 'object',
        hasConfig: config !== null,
        activeCount: active.size,
        at: Date.now(),
      };
      if (!filter) return [];
      const summaries = latestCatalog;
      if (!Array.isArray(summaries) || summaries.length === 0) return [];
      const hidden = hiddenNames(summaries, config);
      DEBUG_STATE.lastList.hidden = [...hidden];
      DEBUG_STATE.lastList.total = summaries.length;
      if (hidden.size === 0) return [];
      // provider 字段必须是 PROXY_PROVIDER（本 provider 的注册名），否则注册表校验
      // 会报 "returned skill … for provider filesystem" 并让整个会话失败。
      return summaries
        .filter(summary => hidden.has(summary.name))
        .map(summary => proxyCandidate(summary, PROXY_PROVIDER, PROXY_RANK));
    },
    async get(candidate, options = {}) {
      const skillName = candidate?.locator?.name ?? candidate?.name;
      return await ctx.skills.get(skillName, { cwd: options?.cwd, signal: options?.signal, scope: undefined });
    },
  };

  ctx.effect(() => ctx.skills.registerProvider((control) => {
    // 保存注册作用域的失效能力；配置变更或活跃会话切换后用它强制重收集，
    // 让代理 provider 的 list() 重新执行（缓存键含 revision）。
    invalidateCatalog = () => control.invalidate();
    return proxy;
  }), 'skill-assistant: proxy provider');

  // ---- 外部 skill provider ------------------------------------------
  // 把「用户拖入并被托管到 external/<name>/SKILL.md」的 skill 作为一等公民注册进 registry，
  // 使模型可加载正文、面板可显示、本插件的关闭开关也能作用（代理 provider 会覆盖同名条目）。
  const externalProvider = {
    name: EXTERNAL_PROVIDER,
    async list() {
      const candidates = [];
      for (const meta of externalSkills.values()) {
        const dir = externalDirOf(meta.name);
        if (dir === undefined) continue;
        try {
          const text = await fsp.readFile(join(dir, 'SKILL.md'), 'utf8');
          const candidate = externalCandidate({ name: meta.name, dir }, text);
          if (candidate !== null) candidates.push(candidate);
        } catch { /* 文件缺失或读取失败：跳过该条，不崩溃 */ }
      }
      return candidates;
    },
    async get(candidate) {
      const meta = externalSkills.get(candidate?.locator?.name);
      const dir = externalDirOf(meta?.name);
      if (dir === undefined) return undefined;
      try {
        const text = await fsp.readFile(join(dir, 'SKILL.md'), 'utf8');
        const definition = externalDefinition(candidate, text);
        return definition ?? undefined;
      } catch {
        return undefined;
      }
    },
  };

  ctx.effect(() => ctx.skills.registerProvider(() => externalProvider), 'skill-assistant: external skill provider');

  // ---- per-agent 层注册（关键）----
  // 上面注册进的是 registry 的（preset）层，filesystem 在每个 agent 的 scope 层各有一份且
  // 更靠内 —— 合并时更内层覆盖更外层，代理被 filesystem 覆盖，关闭开关失效。
  // 这里把代理直接插进「每个 agent 自己的 scope 层」，与 filesystem 同层，靠 rank 1 胜出。
  // 直接在 registry 的 ScopedLayers 上用 agent 作用域的 ctx 做 effect，就能落到 agent 层。
  const agentLayerDisposers = new Map();
  const registeredAgentIds = new Set();
  const registerAgentLayerProxy = (agent) => {
    const actx = agent?.ctx;
    if (actx === undefined || typeof actx.inject !== 'function' || registeredAgentIds.has(agent.id)) return;
    registeredAgentIds.add(agent.id);
    actx.inject(['skills'], (scoped) => {
      const areg = scoped.skills;
      if (areg === undefined || !areg.layers) return;
      try {
        // 用 agent 作用域的 ctx（actx）决定层 → 插进该 agent 的 scope 层，与 filesystem 同层。
        const dispose = areg.layers.effect(actx, (layer) => {
          // 若该层已存在同名（旧注册残留 / 多次注册）：直接覆盖底层 Map，确保是本插件
          // 最新的代理（旧闭包可能持有过期的 latestCatalog）。NamedEntries 无 delete，
          // 但内部 data 是 Map，可安全替换后 insert。
          try {
            if (layer.providers.data?.has?.(PROXY_PROVIDER)) layer.providers.data.delete(PROXY_PROVIDER);
          } catch { /* ignore */ }
          const undo = layer.providers.insert(PROXY_PROVIDER, { provider: proxy, order: -1 });
          return undo;
        }, { label: 'skill-assistant: agent-layer proxy provider' });
        if (typeof dispose === 'function') agentLayerDisposers.set(agent.id, dispose);
      } catch { /* 注册失败时该 agent 退回 global 层代理（仍不崩） */ }
    });
  };
  if (typeof ctx.agents?.list === 'function') {
    for (const agent of ctx.agents.list()) registerAgentLayerProxy(agent);
  }
  ctx.on('agent/created', ({ agent }) => registerAgentLayerProxy(agent));

  // 浏览器上报活跃会话时，顺手把「最近一次看到该会话的 scope」记下来（若已有）。
  // 面板路由的 catalog 调用会经过 registry，这里的反查因此通常已就绪。

  return { ROUTE_PREFIX, activeSessionOf: activeSession, configOf, scopes };
}

/** 配置域记录的最小结构校验：任何形状的 JSON 都接受，读取时再规整。 */
function looseConfigSchema() {
  return {
    safeParse(value) {
      return value !== null && typeof value === 'object'
        ? { success: true, data: value }
        : { success: false, error: new Error('config record must be an object') };
    },
    parse(value) {
      if (value === null || typeof value !== 'object') throw new Error('config record must be an object');
      return value;
    },
  };
}
