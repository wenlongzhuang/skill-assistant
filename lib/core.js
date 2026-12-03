/**
 * Skill Assistant 的纯逻辑层：不依赖 DSH 运行时，可被 Host、Client 与 node:test 共用。
 *
 * 全部函数都是纯函数（不读文件、不碰网络），Host 与浏览器两端的打包脚本会把它内联进各自的 bundle。
 */

/** 配置域里存的单个条目。只存用户改过的部分：顺序、开关、备注。 */
export function emptyConfig(sessionId, now = Date.now()) {
  // collapsed: true = 默认收起（挂件形态）。新会话首次打开时面板不自动展开。
  return { sessionId, items: [], collapsed: true, updatedAt: now };
}

/** 合法 skill 名（与 DSH 的 kebab-case 规则一致）。 */
export const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** 外部系统（会话 id、cwd）可能不受 kebab-case 约束：服务端只做长度与字符白名单校验。 */
export const SESSION_ID_RE = /^[A-Za-z0-9._:-]{1,200}$/;

/** 本机 skill 来源 → 面板里显示的「类型」。 */
export const SOURCE_LABELS = {
  'project-dsh': 'project',
  'project-agents': 'project',
  custom: 'custom',
  'user-dsh': 'user',
  'user-agents': 'user',
  bundled: 'bundled',
  runtime: 'runtime',
  registry: 'registry',
};

/**
 * 把 metadata 里的任意值规整成标签数组。
 * @param {unknown} metadata skill frontmatter 的 metadata 对象
 * @returns {string[]} 去重后的标签
 */
export function tagsOf(metadata) {
  if (metadata === null || typeof metadata !== 'object') return [];
  const raw = metadata.tags;
  const list = typeof raw === 'string' ? raw.split(/[,，]/) : Array.isArray(raw) ? raw : [];
  const out = [];
  for (const entry of list) {
    if (typeof entry !== 'string') continue;
    const tag = entry.trim();
    if (tag !== '' && !out.includes(tag)) out.push(tag);
  }
  return out;
}

/**
 * 把 DSH 的 skill summary 映射成面板行（SkillNode 的实现）。
 * @param {object} summary `ctx.skills.list()` 或 `skills/list` Remote 返回的条目
 * @param {object} [local] 该条目的会话内覆盖（note/enabled）
 * @param {boolean} [missing] catalog 中已不存在的条目
 * @returns {object} 面板行
 */
export function toSkillRow(summary, local, missing = false) {
  const source = typeof summary.source === 'string' ? summary.source : 'registry';
  return {
    id: summary.name,
    name: summary.name,
    type: SOURCE_LABELS[source] ?? source,
    sourceLabel: source,
    description: typeof summary.description === 'string' ? summary.description : '',
    whenToUse: typeof summary.whenToUse === 'string' ? summary.whenToUse : '',
    tags: tagsOf(summary.metadata),
    note: typeof local?.note === 'string' ? local.note : '',
    enabled: local?.enabled !== false,
    source: source === 'runtime' || source === 'registry' ? 'registry' : 'filesystem',
    path: typeof summary.path === 'string' ? summary.path : '',
    disabledModelInvocation: summary.invocation?.modelInvocable === false,
    // 是否为「本插件导入并托管」的外部 skill（面板据此显示删除入口）。
    external: summary.provider === 'skill-assistant-external',
    missing,
  };
}

/**
 * 合并「本会话配置」与「实时目录」，得到右侧列表。
 * 配置里引用了但目录里已经没有的 skill 保留为 missing 行，不静默删除用户的选择。
 * @param {object} config 会话配置
 * @param {object[]} catalog 实时目录（summary 数组）
 * @returns {{ rows: object[], missingCount: number }}
 */
export function mergeRows(config, catalog) {
  const byName = new Map();
  for (const summary of catalog ?? []) {
    if (summary && typeof summary.name === 'string') byName.set(summary.name, summary);
  }
  const rows = [];
  let missingCount = 0;
  for (const item of config?.items ?? []) {
    const summary = byName.get(item.id);
    if (summary === undefined) {
      missingCount += 1;
      rows.push(toSkillRow({ name: item.id, description: '', source: 'registry' }, item, true));
      continue;
    }
    rows.push(toSkillRow(summary, item, false));
  }
  return { rows, missingCount };
}

/**
 * 左侧「全部 Skill」：目录里尚未加入本会话的条目。
 * @param {object[]} catalog 实时目录
 * @param {object} config 会话配置
 * @returns {object[]} 可添加的行
 */
export function availableRows(catalog, config) {
  const added = new Set((config?.items ?? []).map(item => item.id));
  return (catalog ?? [])
    .filter(summary => typeof summary?.name === 'string' && !added.has(summary.name))
    .map(summary => toSkillRow(summary));
}

/** 面板右下角的计数文案数据。 */
export function summaryCounts(rows) {
  const total = rows.length;
  const enabled = rows.filter(row => row.enabled).length;
  return { total, enabled, disabled: total - enabled };
}

/**
 * 添加一条：不存在则追加；已存在则移动到底部（二次添加的验收项），并把移动前的下标回传用于高亮。
 * @param {string[]} ids 当前顺序
 * @param {string} id 要添加的 id
 * @returns {{ ids: string[], inserted: boolean, previousIndex: number }}
 */
export function addOrMoveToEnd(ids, id) {
  const next = ids.filter(entry => entry !== id);
  const previousIndex = ids.indexOf(id);
  next.push(id);
  return { ids: next, inserted: previousIndex < 0, previousIndex };
}

/**
 * 从 source 位置移动到 target 位置（列表内部拖拽排序）。
 * @param {string[]} ids 当前顺序
 * @param {string} id 被拖动的 id
 * @param {number} targetIndex 目标下标（插入位置，按移动后的数组计）
 * @returns {string[]} 新顺序
 */
export function moveTo(ids, id, targetIndex) {
  if (!ids.includes(id)) return [...ids];
  const next = ids.filter(entry => entry !== id);
  const clamped = Math.max(0, Math.min(next.length, Number.isInteger(targetIndex) ? targetIndex : next.length));
  next.splice(clamped, 0, id);
  return next;
}

/**
 * 移除一条。
 * @param {string[]} ids 当前顺序
 * @param {string} id 要移除的 id
 * @returns {string[]} 新顺序
 */
export function removeId(ids, id) {
  return ids.filter(entry => entry !== id);
}

/**
 * 在已有配置上应用一次编辑，返回新配置（不修改入参）。
 * @param {object} config 原配置
 * @param {{kind: string, [key: string]: unknown}} action 编辑动作
 * @param {number} [now] 时间戳
 * @returns {object} 新配置
 */
export function applyAction(config, action, now = Date.now()) {
  const base = {
    sessionId: config?.sessionId ?? '',
    items: Array.isArray(config?.items) ? config.items.map(item => ({ ...item })) : [],
    collapsed: config?.collapsed === true,
    updatedAt: config?.updatedAt ?? 0,
  };
  const ids = base.items.map(item => item.id);
  switch (action?.kind) {
    case 'add':
    case 'move-end': {
      if (!SKILL_NAME_RE.test(String(action.id ?? ''))) return base;
      const { ids: next } = addOrMoveToEnd(ids, action.id);
      base.items = next.map((id) => {
        const existing = base.items.find(item => item.id === id);
        return existing ?? { id, enabled: true, note: '' };
      });
      break;
    }
    case 'reorder': {
      const next = moveTo(ids, String(action.id ?? ''), action.targetIndex);
      base.items = next.map(id => base.items.find(item => item.id === id));
      break;
    }
    case 'remove': {
      base.items = base.items.filter(item => item.id !== action.id);
      break;
    }
    case 'toggle': {
      base.items = base.items.map(item => item.id === action.id ? { ...item, enabled: action.enabled === true } : item);
      break;
    }
    case 'note': {
      const note = typeof action.note === 'string' ? action.note.slice(0, 500) : '';
      base.items = base.items.map(item => item.id === action.id ? { ...item, note } : item);
      break;
    }
    case 'collapsed': {
      base.collapsed = action.collapsed === true;
      break;
    }
    case 'enable-all':
    case 'disable-all': {
      const enabled = action.kind === 'enable-all';
      base.items = base.items.map(item => ({ ...item, enabled }));
      break;
    }
    case 'clear': {
      base.items = [];
      break;
    }
    default:
      return base;
  }
  base.updatedAt = now;
  return base;
}

/**
 * 校验并规整来自浏览器的配置（Host 写入前调用）。
 * @param {unknown} raw 原始输入
 * @param {string} sessionId 期望的会话 id
 * @returns {{ ok: true, config: object } | { ok: false, reason: string }}
 */
export function sanitizeConfig(raw, sessionId) {
  if (raw === null || typeof raw !== 'object') return { ok: false, reason: 'config must be an object' };
  if (!SESSION_ID_RE.test(typeof sessionId === 'string' ? sessionId : '')) {
    return { ok: false, reason: 'sessionId is required' };
  }
  // 斜杠命令 `/name` 按名字触发，所以条目名沿用 kebab-case 白名单。
  const nameOf = (item) => {
    const id = String(item?.id ?? '');
    return SKILL_NAME_RE.test(id) || /^[A-Za-z0-9._:-]{1,200}$/.test(id) ? id : '';
  };
  const items = [];
  const seen = new Set();
  for (const item of Array.isArray(raw.items) ? raw.items : []) {
    if (item === null || typeof item !== 'object') continue;
    const id = nameOf(item);
    if (id === '' || seen.has(id)) continue;
    seen.add(id);
    items.push({
      id,
      enabled: item.enabled !== false,
      note: typeof item.note === 'string' ? item.note.slice(0, 500) : '',
    });
  }
  return {
    ok: true,
    config: {
      sessionId,
      items,
      collapsed: raw.collapsed === true,
      updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : Date.now(),
    },
  };
}

/**
 * 模型侧应看到的 skill：隐藏「本会话加入但被关闭」的，以及「默认不在清单里」的。
 * - 未在本会话配置中出现的 skill：保持可见（配置为空 = 不过滤，避免新会话被清空）。
 * - 配置中 enabled=false：隐藏。
 * - `disable-model-invocation` 的 skill：仍转发给注册表自身判断，这里不改变。
 * @param {object[]} summaries 目录
 * @param {object|null|undefined} config 会话配置
 * @returns {object[]} 过滤后的目录
 */
export function filterSummaryForSession(summaries, config) {
  const list = Array.isArray(summaries) ? summaries : [];
  if (config === null || config === undefined) return list;
  const items = Array.isArray(config.items) ? config.items : [];
  if (items.length === 0) return list;
  const disabled = new Set(items.filter(item => item.enabled === false).map(item => item.id));
  if (disabled.size === 0) return list;
  return list.filter(summary => !disabled.has(summary?.name));
}

/**
 * 把 skill 查询的 scope（据内核实现即发起查询的 agent 对象本身）解析成会话 id。
 * 内核以 `scopeTarget(agent, agent)` 把 agent 自身作为 scope key，因此可按键对象身份
 * 在 agent 列表里精确命中，得到唯一可靠的 scope→sessionId 映射。
 * @param {object[]} agents 现有 agent 列表（`ctx.agents.list()`）
 * @param {unknown} scope SkillViewOptions.scope
 * @returns {string|undefined} 命中的会话 id
 */
export function matchAgentSession(agents, scope) {
  if (scope === null || typeof scope !== 'object') return undefined;
  const list = Array.isArray(agents) ? agents : [];
  for (const agent of list) {
    if (agent === scope && typeof agent?.id === 'string' && agent.id !== '') return agent.id;
  }
  return undefined;
}

/**
 * 把某次 skill 查询绑定的 scope（一个 agent 对象）记成「活跃会话」。
 * 内核没有公开的 scope→sessionId 映射，浏览器也拿不到 agent 对象，所以靠
 * Host 在 pre-step 阶段登记：这一步的 agent 就是面板所在会话的 agent。
 *
 * 只有同一会话的面板 heartbeat 已经把该 sessionId 报活时才登记，
 * 避免把后台 subagent 的 scope 误当成用户会话（subagent 没有面板上报）。
 * @param {Map<string, number>} active 浏览器上报的活跃会话表
 * @param {Map<string, object>} scopes sessionId → 该会话的 scope 对象
 * @param {object|undefined} scope 本次查询的 scope（agent）
 * @param {number} now
 * @param {number} ttlMs
 * @returns {string|undefined} 命中的 sessionId
 */
export function rememberScope(active, scopes, scope, now = Date.now(), ttlMs = 90_000) {
  if (scope === null || typeof scope !== 'object') return undefined;
  // 1) 已登记过的 scope 直接复用。
  for (const [sessionId, known] of scopes) {
    if (known === scope) {
      const at = active.get(sessionId);
      return at !== undefined && now - at <= ttlMs ? sessionId : undefined;
    }
  }
  // 2) 只有一个会话在报活、且它还没有 scope 时，把当前 scope 认给它。
  let only;
  let onlyAt = 0;
  let count = 0;
  for (const [sessionId, at] of active) {
    if (now - at > ttlMs) continue;
    count += 1;
    only = sessionId;
    onlyAt = at;
  }
  if (count === 1 && scopes.get(only) !== scope) {
    scopes.set(only, scope);
    return only;
  }
  return undefined;
}

/**
 * 反向查：这个 scope 对应的会话 id（已登记过才有）。
 * @param {Map<string, object>} scopes sessionId → scope
 * @param {object|undefined} scope 待查的 scope
 * @returns {string|undefined}
 */
export function sessionOfScope(scopes, scope) {
  if (scope === null || typeof scope !== 'object') return undefined;
  for (const [sessionId, known] of scopes) {
    if (known === scope) return sessionId;
  }
  return undefined;
}

/**
 * 当前活动会话是否应该影响模型目录（只有浏览器上报过、且配置里确实有被关闭项时才介入）。
 * @param {string|undefined} activeSessionId 活跃会话
 * @param {object|null|undefined} config 该会话配置
 * @returns {boolean}
 */
export function shouldFilterFor(activeSessionId, config) {
  return typeof activeSessionId === 'string' && activeSessionId !== ''
    && config !== null && config !== undefined
    && Array.isArray(config.items) && config.items.some(item => item.enabled === false);
}

/**
 * 从目录里挑出「本会话关闭、需要拦截」的 skill 名。
 * 返回的集合交给代理 provider 覆盖同名条目（rank 1 压过一切）。
 * @param {object[]} summaries 实时目录
 * @param {object} config 会话配置（调用方保证非空 items）
 * @returns {Set<string>} 需要隐藏的 skill 名
 */
export function hiddenNames(summaries, config) {
  const visible = new Set(filterSummaryForSession(summaries, config).map(summary => summary.name));
  const hidden = new Set();
  for (const summary of summaries) {
    if (!visible.has(summary.name)) hidden.add(summary.name);
  }
  return hidden;
}

/**
 * 构造代理 provider 的候选条目——用于「覆盖并禁用」被本会话关闭的 skill。
 *
 * 两个关键约束（都由 DSH skill 注册表强制）：
 * 1. `candidate.provider` 必须严格等于 provider 注册名（见 dsh-skill validateCandidate：
 *    `candidate.provider !== providerName` 即抛错），否则报
 *    `provider "…" returned skill "…" for provider "filesystem"` 让整个会话失败。
 * 2. 本条目存在的唯一目的就是「让模型/用户都看不到这个 skill」。注册表合并候选时是
 *    同名条目的覆盖关系，覆盖后条目仍在目录里——必须把 invocation 改成不可调用，
 *    `isModelInvocable`/`isUserInvocable` 才会把它从模型目录和 `/` 菜单里过滤掉。
 *    原文件的 invocation 不能原样复制。
 *
 * @param {object} summary filesystem 提供的 skill summary
 * @param {string} proxyName 代理 provider 的注册名
 * @param {number} rank 代理层 rank
 * @returns {object} 合法的、被禁用的 provider 候选
 */
export function proxyCandidate(summary, proxyName, rank) {
  return {
    name: summary.name,
    description: summary.description,
    ...summary.whenToUse === undefined ? {} : { whenToUse: summary.whenToUse },
    // 强制不可调用：本候选只用于隐藏被关闭的 skill。
    invocation: { modelInvocable: false, userInvocable: false },
    source: summary.source,
    // 覆写为代理 provider 名，满足注册表的 provider 一致性校验。
    provider: proxyName,
    ...summary.resourceBase === undefined ? {} : { resourceBase: summary.resourceBase },
    rank,
    locator: { name: summary.name },
    ...summary.path === undefined ? {} : { path: summary.path },
    ...summary.metadata === undefined ? {} : { metadata: summary.metadata },
  };
}

/**
 * 浏览器要求的数据形状：把会话配置裁成 wire 格式。
 * @param {object} config 配置
 * @returns {object} wire
 */
export function toWireConfig(config) {
  return {
    sessionId: config.sessionId,
    items: (config.items ?? []).map(item => ({ id: item.id, enabled: item.enabled !== false, note: item.note ?? '' })),
    collapsed: config.collapsed === true,
    updatedAt: config.updatedAt ?? 0,
  };
}

/**
 * Host 返回给浏览器的目录行：补齐面板要显示的元数据。
 * @param {object} summary skill registry summary
 * @param {object|null} config 会话配置
 * @returns {object} 目录条目
 */
export function catalogEntry(summary, config) {
  const item = (config?.items ?? []).find(entry => entry.id === summary.name);
  return {
    ...toSkillRow(summary, item),
    metadata: summary.metadata ?? {},
    rank: typeof summary.rank === 'number' ? summary.rank : undefined,
    provider: summary.provider,
    modelInvocable: summary.invocation?.modelInvocable !== false,
    userInvocable: summary.invocation?.userInvocable !== false,
  };
}

/** 活跃会话过期时间：浏览器每 30s 心跳一次，90s 未上报即视为不活跃。 */
export const ACTIVE_TTL_MS = 90_000;

// ---------------------------------------------------------------------------
// 外部 skill（导入/托管）相关纯函数
// ---------------------------------------------------------------------------

/** 外部 skill provider 的注册名（candidate.provider 必须等于它）。 */
export const EXTERNAL_PROVIDER = 'skill-assistant-external';

/**
 * 外部 skill 在注册表里的 rank。数字越大越靠后/越弱。
 * 内置 filesystem 为 100；外部取 150 保证「同名冲突时内置优先」，避免外部副本意外顶掉内置。
 * 代理 provider 为 1（最优先，用于隐藏/覆盖）。外部与内置通常不同名，rank 只影响冲突。
 */
export const EXTERNAL_RANK = 150;

/** 外部 skill 默认模型/用户可调用（导入即可用）。 */
const EXTERNAL_INVOCATION = { modelInvocable: true, userInvocable: true };

/** 单文件与整包大小上限（字节）。 */
export const EXTERNAL_FILE_LIMIT = 2 * 1024 * 1024;
export const EXTERNAL_PACK_LIMIT = 8 * 1024 * 1024;

/**
 * 解析 SKILL.md 的 YAML-ish frontmatter（仅支持本插件需要的简单键值）。
 * 只认 `key: value` 顶层标量；`metadata` 支持一层嵌套的 `tags: [a, b]`。
 * 解析失败或缺 description 由调用方裁决。
 * @param {string} text SKILL.md 全文
 * @returns {{ ok: boolean, frontmatter: object, body: string, reason?: string }}
 */
export function parseSkillFrontmatter(text) {
  const source = typeof text === 'string' ? text : '';
  const normalized = source.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    // 无 frontmatter：整篇作为 body，frontmatter 为空。
    return { ok: true, frontmatter: {}, body: normalized };
  }
  const end = normalized.indexOf('\n---', 3);
  if (end < 0) return { ok: false, frontmatter: {}, body: '', reason: 'frontmatter 未闭合' };
  const raw = normalized.slice(4, end);
  const body = normalized.slice(end + 4).replace(/^\n/, '');
  const frontmatter = {};
  const metadata = {};
  let currentMap = null;
  for (const rawLine of raw.split('\n')) {
    const line = rawLine.replace(/\t/g, '  ');
    if (line.trim() === '' || line.trim().startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    const content = line.trim();
    const colon = content.indexOf(':');
    if (colon < 0) continue;
    const key = content.slice(0, colon).trim();
    const rawValue = content.slice(colon + 1).trim();
    if (indent > 0 && currentMap !== null) {
      // 嵌套层（目前仅 metadata）。
      currentMap[key] = parseScalar(rawValue);
      continue;
    }
    if (rawValue === '') {
      // 进入一个嵌套映射（如 metadata:）。
      currentMap = metadata;
      frontmatter[key] = metadata;
      continue;
    }
    currentMap = null;
    frontmatter[key] = parseScalar(rawValue);
  }
  return { ok: true, frontmatter, body };
}

/** 把 frontmatter 的标量字符串转成恰当类型（string / boolean / number / string[]）。 */
function parseScalar(value) {
  const v = value.trim();
  if (v === '') return '';
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^-?\d+$/.test(v)) return Number(v);
  if ((v.startsWith('[') && v.endsWith(']'))) {
    return v.slice(1, -1).split(',').map(s => s.trim().replace(/^['"]|['"]$/g, '')).filter(s => s !== '');
  }
  return v.replace(/^['"]|['"]$/g, '');
}

/**
 * 校验导入请求载荷并归一化。不做文件系统操作，纯校验。
 * @param {unknown} raw 请求体
 * @returns {{ ok: true, name: string, files: {path: string, contentBase64: string}[] } | { ok: false, reason: string }}
 */
export function validateImportPayload(raw) {
  const skill = raw && typeof raw === 'object' ? raw.skill ?? raw : null;
  if (skill === null || typeof skill !== 'object') return { ok: false, reason: 'skill 载荷缺失' };
  const files = Array.isArray(skill.files) ? skill.files : null;
  if (files === null || files.length === 0) return { ok: false, reason: 'files 至少需要一个文件' };
  let total = 0;
  const normalized = [];
  const seen = new Set();
  for (const file of files) {
    if (file === null || typeof file !== 'object') continue;
    const rel = normalizeRelPath(String(file.path ?? ''));
    if (rel === '') return { ok: false, reason: '文件路径非法' };
    if (seen.has(rel)) return { ok: false, reason: `重复文件路径：${rel}` };
    seen.add(rel);
    const b64 = typeof file.contentBase64 === 'string' ? file.contentBase64 : '';
    const size = Math.floor((b64.length * 3) / 4);
    if (size > EXTERNAL_FILE_LIMIT) return { ok: false, reason: `单文件超过上限：${rel}` };
    total += size;
    if (total > EXTERNAL_PACK_LIMIT) return { ok: false, reason: '整包超过上限' };
    normalized.push({ path: rel, contentBase64: b64 });
  }
  if (normalized.length === 0) return { ok: false, reason: '没有合法的文件' };
  // 若所有文件都落在同一个顶层目录下（拖入整个文件夹的典型形态），剥掉该层，
  // 让 SKILL.md 位于导入根。避免托管目录里再套一层同名文件夹。
  const tops = new Set(normalized.map(f => f.path.split('/')[0]));
  const allNested = normalized.every(f => f.path.includes('/'));
  let filesOut = normalized;
  if (tops.size === 1 && allNested) {
    const top = [...tops][0];
    filesOut = normalized.map(f => ({ ...f, path: f.path.slice(top.length + 1) }));
  }
  // name：显式给优先，否则从 SKILL.md frontmatter 或根目录名推断。
  let name = SKILL_NAME_RE.test(String(skill.name ?? '')) ? String(skill.name) : '';
  if (name === '') {
    const skillMd = filesOut.find(f => f.path === 'SKILL.md') ?? filesOut.find(f => f.path.endsWith('/SKILL.md'));
    if (skillMd !== undefined) {
      let text = '';
      try { text = Buffer.from(skillMd.contentBase64, 'base64').toString('utf8'); } catch { text = ''; }
      const parsed = parseSkillFrontmatter(text);
      const fmName = parsed.ok ? String(parsed.frontmatter.name ?? '') : '';
      if (SKILL_NAME_RE.test(fmName)) name = fmName;
      if (name === '' && skillMd.path.includes('/')) {
        name = skillMd.path.split('/')[0];
      }
      if (name === '' && tops.size === 1) name = [...tops][0];
    } else {
      // 扁平单文件：用文件名去扩展名。
      const single = filesOut[0].path.split('/').pop() ?? '';
      name = single.replace(/\.md$/i, '');
    }
  }
  if (!SKILL_NAME_RE.test(name)) return { ok: false, reason: `skill 名非法：${name || '(空)'}，需 kebab-case` };
  // 必须有 SKILL.md 或单个 .md 正文。
  const hasSkillMd = filesOut.some(f => f.path === 'SKILL.md' || f.path.endsWith('/SKILL.md'));
  const hasFlattened = filesOut.length === 1 && /\.md$/i.test(filesOut[0].path);
  if (!hasSkillMd && !hasFlattened) return { ok: false, reason: '缺少 SKILL.md' };
  return { ok: true, name, files: filesOut };
}

/**
 * 归一化相对路径：只允许 POSIX 相对路径，禁止绝对路径、盘符、`..`、反斜杠穿越。
 * @param {string} input
 * @returns {string} 归一化后的相对路径（非法返回 ''）
 */
export function normalizeRelPath(input) {
  if (typeof input !== 'string' || input === '') return '';
  const s = input.replace(/\\/g, '/').trim();
  if (s.startsWith('/') || /^[A-Za-z]:/.test(s)) return '';
  const parts = [];
  for (const seg of s.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') return '';
    parts.push(seg);
  }
  return parts.join('/');
}

/**
 * 从 SKILL.md 全文构造外部 provider 的 candidate（list() 用）。
 * @param {object} meta 托管记录 { name, dir }
 * @param {string} skillMdText SKILL.md 全文
 * @returns {object|null} 合法 candidate（或 null 表示不合格）
 */
export function externalCandidate(meta, skillMdText) {
  const parsed = parseSkillFrontmatter(skillMdText);
  if (!parsed.ok) return null;
  const fm = parsed.frontmatter;
  const name = SKILL_NAME_RE.test(String(meta.name)) ? meta.name : (SKILL_NAME_RE.test(String(fm.name ?? '')) ? fm.name : '');
  const description = typeof fm.description === 'string' ? fm.description.trim() : '';
  if (name === '' || description === '') return null;
  return {
    name,
    description,
    ...typeof fm.whenToUse === 'string' ? { whenToUse: fm.whenToUse } : {},
    invocation: { ...EXTERNAL_INVOCATION },
    source: 'custom',
    provider: EXTERNAL_PROVIDER,
    rank: EXTERNAL_RANK,
    path: meta.dir ? `${meta.dir}/SKILL.md` : undefined,
    locator: { name, dir: meta.dir },
    ...Object.keys(fm.metadata ?? {}).length > 0 ? { metadata: fm.metadata } : {},
  };
}

/**
 * 从 SKILL.md 全文构造外部 provider 的完整 definition（get() 用）。
 * @param {object} candidate list() 返回的候选
 * @param {string} skillMdText SKILL.md 全文
 * @returns {object|null}
 */
export function externalDefinition(candidate, skillMdText) {
  const parsed = parseSkillFrontmatter(skillMdText);
  if (!parsed.ok) return null;
  const fm = parsed.frontmatter;
  const description = typeof fm.description === 'string' ? fm.description.trim() : candidate.description;
  if (!SKILL_NAME_RE.test(candidate.name) || description === '') return null;
  return {
    name: candidate.name,
    description,
    ...typeof fm.whenToUse === 'string' ? { whenToUse: fm.whenToUse } : {},
    invocation: { ...EXTERNAL_INVOCATION },
    source: 'custom',
    provider: EXTERNAL_PROVIDER,
    content: parsed.body,
    path: candidate.path,
    ...Object.keys(fm.metadata ?? {}).length > 0 ? { metadata: fm.metadata } : {},
  };
}
