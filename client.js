/**
 * Skill Assistant — 浏览器半边。
 *
 * DSH 的 Web 插件以「懒加载 CJS 工厂」的形式投递：执行这个文件只注册工厂，
 * 模块体（含样式注入）在被 materialize 时才运行。
 *
 * 挂载点：`conversation.composer.dock`（输入框上方的会话级 dock，宿主渲染为一行 flex）。
 * 折叠时是一枚胶囊；展开时在输入框上方浮出一张卡片（absolute 定位，不挤压对话流）。
 */

/* ==== 内联自 lib/core.js（纯函数，无副作用）——为避免顶层 ESM import 在 Web 模块加载器下的语法错误，客户端直接内联这些函数。改动请改 lib/core.js 后重新生成。 ==== */
/**
 * Skill Assistant 的纯逻辑层：不依赖 DSH 运行时，可被 Host、Client 与 node:test 共用。
 *
 * 全部函数都是纯函数（不读文件、不碰网络），Host 与浏览器两端的打包脚本会把它内联进各自的 bundle。
 */

/** 配置域里存的单个条目。只存用户改过的部分：顺序、开关、备注。 */
function emptyConfig(sessionId, now = Date.now()) {
  // collapsed: true = 默认收起（挂件形态）。新会话首次打开时面板不自动展开。
  return { sessionId, items: [], collapsed: true, updatedAt: now };
}

/** 合法 skill 名（与 DSH 的 kebab-case 规则一致）。 */
const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** 外部系统（会话 id、cwd）可能不受 kebab-case 约束：服务端只做长度与字符白名单校验。 */
const SESSION_ID_RE = /^[A-Za-z0-9._:-]{1,200}$/;

/** 本机 skill 来源 → 面板里显示的「类型」。 */
const SOURCE_LABELS = {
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
function tagsOf(metadata) {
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
function toSkillRow(summary, local, missing = false) {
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
function mergeRows(config, catalog) {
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
function availableRows(catalog, config) {
  const added = new Set((config?.items ?? []).map(item => item.id));
  return (catalog ?? [])
    .filter(summary => typeof summary?.name === 'string' && !added.has(summary.name))
    .map(summary => toSkillRow(summary));
}

/** 面板右下角的计数文案数据。 */
function summaryCounts(rows) {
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
function addOrMoveToEnd(ids, id) {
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
function moveTo(ids, id, targetIndex) {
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
function removeId(ids, id) {
  return ids.filter(entry => entry !== id);
}

/**
 * 在已有配置上应用一次编辑，返回新配置（不修改入参）。
 * @param {object} config 原配置
 * @param {{kind: string, [key: string]: unknown}} action 编辑动作
 * @param {number} [now] 时间戳
 * @returns {object} 新配置
 */
function applyAction(config, action, now = Date.now()) {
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
function sanitizeConfig(raw, sessionId) {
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
function filterSummaryForSession(summaries, config) {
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
function matchAgentSession(agents, scope) {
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
function rememberScope(active, scopes, scope, now = Date.now(), ttlMs = 90_000) {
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
function sessionOfScope(scopes, scope) {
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
function shouldFilterFor(activeSessionId, config) {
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
function hiddenNames(summaries, config) {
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
function proxyCandidate(summary, proxyName, rank) {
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
function toWireConfig(config) {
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
function catalogEntry(summary, config) {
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
const ACTIVE_TTL_MS = 90_000;

// ---------------------------------------------------------------------------
// 外部 skill（导入/托管）相关纯函数
// ---------------------------------------------------------------------------

/** 外部 skill provider 的注册名（candidate.provider 必须等于它）。 */
const EXTERNAL_PROVIDER = 'skill-assistant-external';

/**
 * 外部 skill 在注册表里的 rank。数字越大越靠后/越弱。
 * 内置 filesystem 为 100；外部取 150 保证「同名冲突时内置优先」，避免外部副本意外顶掉内置。
 * 代理 provider 为 1（最优先，用于隐藏/覆盖）。外部与内置通常不同名，rank 只影响冲突。
 */
const EXTERNAL_RANK = 150;

/** 外部 skill 默认模型/用户可调用（导入即可用）。 */
const EXTERNAL_INVOCATION = { modelInvocable: true, userInvocable: true };

/** 单文件与整包大小上限（字节）。 */
const EXTERNAL_FILE_LIMIT = 2 * 1024 * 1024;
const EXTERNAL_PACK_LIMIT = 8 * 1024 * 1024;

/**
 * 解析 SKILL.md 的 YAML-ish frontmatter（仅支持本插件需要的简单键值）。
 * 只认 `key: value` 顶层标量；`metadata` 支持一层嵌套的 `tags: [a, b]`。
 * 解析失败或缺 description 由调用方裁决。
 * @param {string} text SKILL.md 全文
 * @returns {{ ok: boolean, frontmatter: object, body: string, reason?: string }}
 */
function parseSkillFrontmatter(text) {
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
function validateImportPayload(raw) {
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
function normalizeRelPath(input) {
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
function externalCandidate(meta, skillMdText) {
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
function externalDefinition(candidate, skillMdText) {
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

/* ==== core.js 内联结束 ==== */


const NS = 'skill-assistant';

window.__ModuleLoader__.load({
  id: 'skill-assistant',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useMemo, useRef, useState } = React;

    const SAVE_DELAY_MS = 250;
    const HEARTBEAT_MS = 30_000;
    const HIGHLIGHT_MS = 1200;

    const zh = {
      'meta.title': 'Skill Assistant',
      'meta.description': '按会话管理 skill：拖拽加入、备注、开关；关闭的 skill 不会进入本轮上下文。',
      'meta.detail': 'docs/DETAIL.md',
      'panel.collapsed.count': '{enabled}/{total} 启用',
      'panel.collapsed.all': '全部 skill',
      'panel.title': '技能栏',
      'panel.subtitle': '本会话的 skill 清单',
      'panel.expand': '展开面板',
      'panel.collapse': '收起面板',
      'panel.refresh': '刷新目录',
      'panel.loadFailed': '加载失败：{message}',
      'panel.saveFailed': '保存失败：{message}',
      'panel.saved': '已保存',
      'panel.emptyMine': '把左侧的 skill 拖到这里，或用 ＋ 添加',
      'panel.emptyAvailable': '没有更多可添加的 skill',
      'panel.dropHere': '松手添加',
      'panel.movedToEnd': '「{name}」已移到底部',
      'panel.search': '搜索名称、描述或标签',
      'panel.available': '全部 skill',
      'panel.mine': '本会话',
      'panel.enableAll': '全部启用',
      'panel.disableAll': '全部关闭',
      'panel.clear': '清空',
      'panel.remove': '移除',
      'panel.add': '添加',
      'panel.note': '备注',
      'panel.noteEdit': '编辑备注',
      'panel.notePlaceholder': '写点备注…',
      'panel.enabled': '已启用',
      'panel.disabled': '已关闭',
      'panel.modelHidden': '模型不可调用',
      'panel.missing': '目录中已不存在',
      'panel.missingHint': '这个 skill 已从目录消失，仍保留在这里，由你决定是否移除。',
      'panel.filter.hint': '关闭后，该 skill 不再出现在本轮上下文和 / 菜单中。',
      'panel.count': '共 {total} 个 · {enabled} 个启用',
      'panel.unknownSession': '当前没有打开的会话，清单不可用。',
      'panel.importFiles': '导入文件',
      'panel.importing': '正在导入…',
      'panel.imported': '已导入「{name}」',
      'panel.importedMany': '已导入 {n} 个 skill',
      'panel.importFailed': '导入失败：{message}',
      'panel.deleteExternal': '删除这个外部 skill（连同托管副本）',
      'panel.deleteExternalConfirm': '确定删除外部 skill「{name}」？将删除托管副本与索引，且不可恢复。',
      'panel.removed': '已删除「{name}」',
      'panel.removeFailed': '删除失败：{message}',
    };

    const en = {
      'meta.title': 'Skill assistant',
      'meta.description': 'Per-session skill list with drag to add, notes, and toggles; disabled skills stay out of the turn context.',
      'meta.detail': 'docs/DETAIL.md',
      'panel.collapsed.count': '{enabled}/{total} on',
      'panel.collapsed.all': 'All skills',
      'panel.title': 'Skills bar',
      'panel.subtitle': 'Skills in this session',
      'panel.expand': 'Expand panel',
      'panel.collapse': 'Collapse panel',
      'panel.refresh': 'Refresh catalog',
      'panel.loadFailed': 'Failed to load: {message}',
      'panel.saveFailed': 'Failed to save: {message}',
      'panel.saved': 'Saved',
      'panel.emptyMine': 'Drag a skill here, or press +',
      'panel.emptyAvailable': 'Nothing left to add',
      'panel.dropHere': 'Drop to add',
      'panel.movedToEnd': '“{name}” moved to the end',
      'panel.search': 'Search name, description, or tag',
      'panel.available': 'All skills',
      'panel.mine': 'This session',
      'panel.enableAll': 'Enable all',
      'panel.disableAll': 'Disable all',
      'panel.clear': 'Clear',
      'panel.remove': 'Remove',
      'panel.add': 'Add',
      'panel.note': 'Note',
      'panel.noteEdit': 'Edit note',
      'panel.notePlaceholder': 'Add a note…',
      'panel.enabled': 'Enabled',
      'panel.disabled': 'Disabled',
      'panel.modelHidden': 'Hidden from model',
      'panel.missing': 'Missing from catalog',
      'panel.missingHint': 'This skill is gone from the catalog; it stays here until you remove it.',
      'panel.filter.hint': 'When off, the skill leaves this turn’s context and the / menu.',
      'panel.count': '{total} total · {enabled} on',
      'panel.unknownSession': 'No open session; the list is unavailable.',
      'panel.importFiles': 'Import files',
      'panel.importing': 'Importing…',
      'panel.imported': 'Imported “{name}”',
      'panel.importedMany': 'Imported {n} skills',
      'panel.importFailed': 'Import failed: {message}',
      'panel.deleteExternal': 'Delete this external skill (and its managed copy)',
      'panel.deleteExternalConfirm': 'Delete external skill “{name}”? This removes the managed copy and index entry, and cannot be undone.',
      'panel.removed': 'Deleted “{name}”',
      'panel.removeFailed': 'Delete failed: {message}',
    };

    /** 面板样式：只用宿主主题令牌，类名统一 sa- 前缀。 */
    const CSS = `
.sa-root { position: relative; display: flex; flex-direction: column; align-items: center; width: 100%; }
.sa-pill {
  display: inline-flex; align-items: center; gap: 6px; height: 24px; padding: 0 10px;
  border-radius: 999px; border: 1.5px solid var(--dsw-alias-state-success-primary, #22c55e);
  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 12px; line-height: 1; cursor: pointer; white-space: nowrap;
}
.sa-pill:hover { background: var(--dsw-alias-interactive-bg-hover-solid, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-label-primary); }
.sa-pill[aria-expanded='true'] { color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-state-success-primary, #22c55e); }
.sa-pill-count { font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-primary); }
.sa-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-state-success-primary); flex: none; }
.sa-dot[data-empty='true'] { background: var(--dsw-alias-state-idle-primary); }

.sa-panel {
  position: absolute; bottom: calc(100% + 8px); left: 50%; transform: translateX(-50%);
  width: min(760px, calc(100vw - 48px)); max-height: min(440px, 62vh);
  display: flex; flex-direction: column; overflow: hidden;
  border-radius: 14px; border: 0.5px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1));
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.18); z-index: 30; text-align: left;
}
.sa-head { display: flex; align-items: center; gap: 8px; padding: 10px 12px 8px; }
.sa-head-title { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary); white-space: nowrap; }
.sa-head-sub { font-size: 11px; color: var(--dsw-alias-label-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sa-spacer { flex: 1 1 auto; }
.sa-icon-btn {
  display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px;
  border-radius: 8px; border: none; background: transparent; color: var(--dsw-alias-label-secondary);
  cursor: pointer; font: inherit; font-size: 12px; padding: 0; flex: none;
}
.sa-icon-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-solid, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-label-primary); }
.sa-icon-btn:disabled { opacity: 0.4; cursor: default; }
.sa-text-btn {
  border: none; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer;
  font: inherit; font-size: 11px; padding: 2px 6px; border-radius: 6px; white-space: nowrap;
}
.sa-text-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-solid, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-label-primary); }
.sa-text-btn:disabled { opacity: 0.4; cursor: default; }
.sa-import-btn { color: #fff; background: var(--dsw-alias-state-info-primary, #3b82f6); font-weight: 600; padding: 2px 8px; }
.sa-import-btn:hover:not(:disabled) { background: var(--dsw-alias-state-info-primary, #3b82f6); filter: brightness(1.1); color: #fff; }

.sa-search { padding: 0 12px 8px; }
.sa-search input {
  width: 100%; box-sizing: border-box; height: 28px; padding: 0 10px; font: inherit; font-size: 12px;
  color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1);
  border: 0.5px solid var(--dsw-alias-border-l1); border-radius: 8px; outline: none;
}
.sa-search input:focus { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); outline-offset: -1px; }

.sa-body { display: grid; grid-template-columns: 1fr 1fr; min-height: 150px; flex: 1 1 auto; overflow: hidden; }
.sa-col { display: flex; flex-direction: column; min-width: 0; overflow: hidden; }
.sa-col + .sa-col { border-left: 0.5px solid var(--dsw-alias-border-l1); }
.sa-col-head { display: flex; align-items: center; gap: 6px; padding: 6px 12px; font-size: 11px; color: var(--dsw-alias-label-secondary); }
.sa-col-list { flex: 1 1 auto; overflow-y: auto; padding: 0 6px 8px; }
.sa-col-list[data-over='true'] { background: var(--dsw-alias-bg-layer-2); box-shadow: inset 0 0 0 1px var(--dsw-alias-brand-primary); border-radius: 8px; }

.sa-row {
  display: grid; grid-template-columns: auto 1fr auto; align-items: start; gap: 6px;
  padding: 6px; border-radius: 8px; cursor: grab;
}
.sa-row + .sa-row { margin-top: 2px; }
.sa-row:hover { background: var(--dsw-alias-interactive-bg-hover-solid, var(--dsw-alias-bg-layer-2)); }
.sa-row[data-dragging='true'] { opacity: 0.45; }
.sa-row[data-highlight='true'] { background: var(--dsw-alias-bg-layer-2); box-shadow: inset 0 0 0 1px var(--dsw-alias-brand-primary); }
.sa-row[data-disabled='true'] .sa-name { color: var(--dsw-alias-label-secondary); }
.sa-row[data-missing='true'] { opacity: 0.65; }
.sa-main { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.sa-line1 { display: flex; align-items: center; gap: 6px; min-width: 0; }
.sa-name { font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-type { font-size: 10px; line-height: 14px; padding: 0 5px; border-radius: 4px; flex: none; color: var(--dsw-alias-label-secondary); border: 0.5px solid var(--dsw-alias-border-l1); }
.sa-flag { font-size: 10px; color: var(--dsw-alias-state-warn-primary); flex: none; }
.sa-desc { font-size: 11px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-tag { font-size: 10px; color: var(--dsw-alias-label-secondary); }
.sa-note { font-size: 11px; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1); border-radius: 4px; padding: 0 4px; cursor: text; border: 0.5px dashed var(--dsw-alias-border-l1); align-self: flex-start; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-note-empty { color: var(--dsw-alias-label-secondary); border-style: dotted; }
.sa-note-input { font: inherit; font-size: 11px; width: 100%; box-sizing: border-box; border-radius: 4px; border: 0.5px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); padding: 1px 4px; outline: none; }
.sa-side { display: flex; align-items: center; gap: 2px; }
.sa-switch { position: relative; width: 28px; height: 16px; border-radius: 999px; border: none; padding: 0; background: var(--dsw-alias-state-idle-primary); cursor: pointer; flex: none; }
.sa-switch[aria-checked='true'] { background: var(--dsw-alias-state-success-primary); }
.sa-switch::after { content: ''; position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: 50%; background: var(--dsw-alias-bg-base); transition: transform 120ms ease; }
.sa-switch[aria-checked='true']::after { transform: translateX(12px); }
.sa-switch:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
.sa-grip { color: var(--dsw-alias-label-secondary); font-size: 11px; cursor: grab; user-select: none; line-height: 16px; }
.sa-empty { padding: 18px 12px; text-align: center; font-size: 11px; color: var(--dsw-alias-label-secondary); border: 1px dashed var(--dsw-alias-border-l1); border-radius: 10px; margin: 4px; }
.sa-foot { display: flex; align-items: center; gap: 8px; padding: 6px 12px; border-top: 0.5px solid var(--dsw-alias-border-l1); font-size: 11px; color: var(--dsw-alias-label-secondary); min-height: 18px; }
.sa-error { color: var(--dsw-alias-state-error-primary); }
.sa-toast { color: var(--dsw-alias-label-primary); }
`;

    /**
     * 面板路由的解析：本插件的浏览器包从 `/plugins/<pkg>/client.js` 加载，但路由挂在
     * Host 根上。页面在 `/plugins/...` 下时先试上级根，页面在根下时先试同源根，
     * 两种载体（Web 与 Electron 外壳）都能落到同一个处理器。
     */
    const resolveUrl = (path) => {
      const here = typeof location === 'undefined' ? '/' : location.href;
      const candidates = [];
      try {
        candidates.push(new URL(`sessionskill/${path}`, new URL('../../', here)));
      } catch {
        /* about:blank 之类的页面没有上级目录 */
      }
      try {
        candidates.push(new URL(`sessionskill/${path}`, new URL('/', here)));
      } catch {
        /* 忽略 */
      }
      return candidates;
    };

    /** 依次尝试候选前缀，任一成功即返回；全部失败时抛出最后一个错误。 */
    const request = async (path, init) => {
      let lastError;
      for (const url of resolveUrl(path)) {
        try {
          const response = await fetch(url, init);
          const body = await response.json().catch(() => ({}));
          if (!response.ok) {
            lastError = new Error(body.error ?? `HTTP ${response.status}`);
            continue;
          }
          return body;
        } catch (cause) {
          lastError = cause;
        }
      }
      throw lastError ?? new Error('request failed');
    };

    const getJson = (path) => request(path, { headers: { accept: 'application/json' } });

    const postJson = (path, payload) => request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });

    /** 把 File 读成 base64（无前缀）。 */
    const readFileAsBase64 = (file) => new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const bytes = new Uint8Array(reader.result);
          let bin = '';
          for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
          resolve(btoa(bin));
        } catch (cause) { reject(cause); }
      };
      reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'));
      reader.readAsArrayBuffer(file);
    });

    /** 一棵子树：搜索、拖拽、行内编辑都在这里。 */
    function PanelView({ sessionId, t, initial }) {
      const [config, setConfig] = useState(() => initial.config ?? emptyConfig(sessionId));
      const [catalog, setCatalog] = useState(initial.skills ?? []);
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState('');
      const [toast, setToast] = useState('');
      const [query, setQuery] = useState('');
      const [dragId, setDragId] = useState(null);
      const [overCol, setOverCol] = useState(null);
      const [highlightId, setHighlightId] = useState(null);
      const [noteOpen, setNoteOpen] = useState(null);
      // 默认收起（挂件形态）：仅当会话配置里明确记录过「曾展开」(collapsed === false) 时才展开。
      const [open, setOpen] = useState(initial.config?.collapsed === false);
      const [importing, setImporting] = useState(false);
      const saveTimer = useRef(null);
      const latest = useRef(config);
      const highlightTimer = useRef(null);
      const fileInputRef = useRef(null);

      latest.current = config;

      const flush = useCallback(async (next) => {
        try {
          await postJson('config', { sessionId, config: toWireConfig(next) });
          setError('');
        } catch (cause) {
          setError(t('panel.saveFailed', { message: String(cause?.message ?? cause) }));
        }
      }, [sessionId, t]);

      const commit = useCallback((next, { persist = true } = {}) => {
        setConfig(next);
        latest.current = next;
        if (!persist) return;
        if (saveTimer.current !== null) clearTimeout(saveTimer.current);
        saveTimer.current = setTimeout(() => {
          saveTimer.current = null;
          void flush(latest.current);
        }, SAVE_DELAY_MS);
      }, [flush]);

      const dispatch = useCallback((action) => {
        commit(applyAction(latest.current, action));
      }, [commit]);

      // 心跳：让 Host 知道当前活跃会话，从而使端口上的开关立即影响目录。
      useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId === '') return undefined;
        let alive = true;
        const beat = () => {
          if (!alive) return;
          void getJson(`active?sessionId=${encodeURIComponent(sessionId)}`).catch(() => {});
        };
        beat();
        const timer = setInterval(beat, HEARTBEAT_MS);
        return () => {
          alive = false;
          clearInterval(timer);
        };
      }, [sessionId]);

      useEffect(() => () => {
        if (saveTimer.current !== null) clearTimeout(saveTimer.current);
        if (highlightTimer.current !== null) clearTimeout(highlightTimer.current);
      }, []);

      const refresh = useCallback(async () => {
        setLoading(true);
        try {
          const body = await getJson(`catalog?sessionId=${encodeURIComponent(sessionId)}`);
          setCatalog(body.skills ?? []);
          if (body.config) {
            setConfig(body.config);
            latest.current = body.config;
          }
          setError('');
        } catch (cause) {
          setError(t('panel.loadFailed', { message: String(cause?.message ?? cause) }));
        } finally {
          setLoading(false);
        }
      }, [sessionId, t]);

      // 每次展开「技能栏」时自动刷新一次目录，直接显示已存在的 skill，无需手动刷新。
      useEffect(() => {
        if (!open) return;
        void refresh();
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [open]);

      const flash = useCallback((message) => {
        setToast(message);
        if (highlightTimer.current !== null) clearTimeout(highlightTimer.current);
        highlightTimer.current = setTimeout(() => {
          setToast('');
          setHighlightId(null);
        }, HIGHLIGHT_MS);
      }, []);

      const addSkill = useCallback((id, name) => {
        const previousIds = latest.current.items.map(item => item.id);
        const existed = previousIds.includes(id);
        dispatch({ kind: 'add', id });
        setHighlightId(id);
        if (highlightTimer.current !== null) clearTimeout(highlightTimer.current);
        highlightTimer.current = setTimeout(() => setHighlightId(null), HIGHLIGHT_MS);
        if (existed) setToast(t('panel.movedToEnd', { name }));
        setOverCol(null);
        setDragId(null);
      }, [dispatch, t]);

      const { rows, missingCount } = useMemo(() => mergeRows(config, catalog), [config, catalog]);
      const available = useMemo(() => availableRows(catalog, config), [catalog, config]);
      const counts = summaryCounts(rows);

      const match = useCallback((row) => {
        const q = query.trim().toLowerCase();
        if (q === '') return true;
        return row.name.toLowerCase().includes(q)
          || row.description.toLowerCase().includes(q)
          || row.note.toLowerCase().includes(q)
          || row.tags.some(tag => tag.toLowerCase().includes(q))
          || row.type.toLowerCase().includes(q);
      }, [query]);

      const mineRows = rows.filter(match);
      const availableFiltered = available.filter(match);

      const onDrop = (event, target) => {
        event.preventDefault();
        const payload = event.dataTransfer?.getData('text/skill-id') || event.dataTransfer?.getData('text/plain');
        const id = payload || dragId;
        if (typeof id !== 'string' || id === '') return;
        if (target === 'mine') {
          addSkill(id);
        } else {
          dispatch({ kind: 'remove', id });
          setOverCol(null);
          setDragId(null);
        }
      };

      /** 点「导入文件」→ 打开隐藏文件框（浏览器原生，可看文件、可多选，不触发拖拽权限）。 */
      const pickImport = useCallback(() => {
        if (importing) return;
        fileInputRef.current?.click?.();
      }, [importing]);

      /** 文件框选中后：逐个读取内容 → external/import。 */
      const onFilesPicked = useCallback(async (event) => {
        const list = event.target?.files;
        const files = list ? Array.from(list) : [];
        if (event.target) event.target.value = '';
        if (files.length === 0) return;
        setImporting(true);
        setError('');
        let ok = 0;
        const errs = [];
        try {
          for (const file of files) {
            try {
              const contentBase64 = await readFileAsBase64(file);
              await postJson('external/import', { skill: { files: [{ path: file.name, contentBase64 }] } });
              ok += 1;
            } catch (cause) {
              errs.push(`${file.name}: ${String(cause?.message ?? cause)}`);
            }
          }
          await refresh();
          if (ok > 0) flash(ok === 1 ? t('panel.imported', { name: files[0].name }) : t('panel.importedMany', { n: ok }));
          if (errs.length > 0) setError(errs[0]);
        } finally {
          setImporting(false);
        }
      }, [refresh, flash, t]);

      /** 删除一个外部 skill（删托管副本 + 索引）。 */
      const removeExternal = useCallback(async (name) => {
        try {
          await postJson('external/remove', { name });
          await refresh();
          flash(t('panel.removed', { name }));
        } catch (cause) {
          setError(t('panel.removeFailed', { message: String(cause?.message ?? cause) }));
        }
      }, [refresh, flash, t]);

      const pill = h('button', {
        type: 'button',
        className: 'sa-pill',
        'aria-expanded': open ? 'true' : 'false',
        'aria-label': open ? t('panel.collapse') : t('panel.expand'),
        title: t('panel.filter.hint'),
        onClick: () => {
          const next = !open;
          setOpen(next);
          commit(applyAction(latest.current, { kind: 'collapsed', collapsed: !next }));
        },
      }, [
        h('span', { key: 'name' }, t('panel.title')),
      ]);

      const rowView = (row, column) => {
        const isDrag = dragId === row.id;
        return h('div', {
          key: `${column}:${row.id}`,
          className: 'sa-row',
          draggable: true,
          'data-dragging': isDrag ? 'true' : undefined,
          'data-highlight': highlightId === row.id ? 'true' : undefined,
          'data-disabled': row.enabled ? undefined : 'true',
          'data-missing': row.missing ? 'true' : undefined,
          title: row.description || row.name,
          onDragStart: (event) => {
            event.dataTransfer?.setData('text/skill-id', row.id);
            event.dataTransfer?.setData('text/plain', row.id);
            if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copyMove';
            setDragId(row.id);
          },
          onDragEnd: () => { setDragId(null); setOverCol(null); },
          onDragOver: (event) => {
            if (dragId === null) return;
            event.preventDefault();
            event.stopPropagation();
            if (column === 'mine') {
              event.dataTransfer && (event.dataTransfer.dropEffect = 'move');
              setOverCol('mine');
            }
          },
          onDrop: (event) => {
            event.stopPropagation();
            onDrop(event, column);
          },
        }, [
          h('span', { key: 'grip', className: 'sa-grip', 'aria-hidden': true, title: t('panel.drag') }, '⠿'),
          h('div', { key: 'main', className: 'sa-main' }, [
            h('div', { key: 'l1', className: 'sa-line1' }, [
              h('span', { key: 'n', className: 'sa-name' }, row.name),
              h('span', { key: 't', className: 'sa-type' }, row.type),
              row.disabledModelInvocation
                ? h('span', { key: 'm', className: 'sa-flag', title: t('panel.modelHidden') }, '· M')
                : null,
              row.missing ? h('span', { key: 'x', className: 'sa-flag', title: t('panel.missingHint') }, t('panel.missing')) : null,
            ]),
            h('div', { key: 'd', className: 'sa-desc' }, row.description),
            row.tags.length > 0 ? h('div', { key: 'g', className: 'sa-tag' }, row.tags.join(' · ')) : null,
            column === 'mine' ? (noteOpen === row.id
              ? h('input', {
                key: 'note-input',
                className: 'sa-note-input',
                autoFocus: true,
                defaultValue: row.note,
                placeholder: t('panel.notePlaceholder'),
                onBlur: (event) => {
                  dispatch({ kind: 'note', id: row.id, note: event.target.value });
                  setNoteOpen(null);
                },
                onKeyDown: (event) => {
                  if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
                  if (event.key === 'Escape') { event.preventDefault(); setNoteOpen(null); }
                },
              })
              : h('span', {
                key: 'note',
                className: row.note === '' ? 'sa-note sa-note-empty' : 'sa-note',
                title: t('panel.noteEdit'),
                onClick: () => setNoteOpen(row.id),
              }, row.note === '' ? t('panel.note') : row.note)) : null,
          ]),
          h('div', { key: 'side', className: 'sa-side' }, column === 'mine' ? [
            h('button', {
              key: 'sw',
              type: 'button',
              className: 'sa-switch',
              role: 'switch',
              'aria-checked': row.enabled ? 'true' : 'false',
              'aria-label': `${row.name}: ${row.enabled ? t('panel.enabled') : t('panel.disabled')}`,
              title: t('panel.filter.hint'),
              onClick: () => dispatch({ kind: 'toggle', id: row.id, enabled: !row.enabled }),
            }),
            h('button', {
              key: 'rm',
              type: 'button',
              className: 'sa-icon-btn',
              title: t('panel.remove'),
              'aria-label': t('panel.remove'),
              onClick: () => dispatch({ kind: 'remove', id: row.id }),
            }, '✕'),
          ] : [
            row.external ? h('button', {
              key: 'del-ext',
              type: 'button',
              className: 'sa-icon-btn',
              title: t('panel.deleteExternal'),
              'aria-label': t('panel.deleteExternal'),
              onClick: () => {
                if (typeof window !== 'undefined' && typeof window.confirm === 'function'
                  && !window.confirm(t('panel.deleteExternalConfirm', { name: row.name }))) return;
                void removeExternal(row.name);
              },
            }, '🗑') : null,
            h('button', {
              key: 'add',
              type: 'button',
              className: 'sa-icon-btn',
              title: t('panel.add'),
              'aria-label': t('panel.add'),
              onClick: () => addSkill(row.id, row.name),
            }, '＋'),
          ]),
        ]);
      };

      const column = (id, title, list, emptyText) => h('div', {
        key: id,
        className: 'sa-col',
        onDragOver: (event) => {
          if (dragId === null) return;
          event.preventDefault();
          event.dataTransfer && (event.dataTransfer.dropEffect = id === 'mine' ? 'copy' : 'move');
          setOverCol(id);
        },
        onDragLeave: () => setOverCol(current => (current === id ? null : current)),
        onDrop: (event) => onDrop(event, id),
      }, [
        h('div', { key: 'head', className: 'sa-col-head' }, [
          h('span', { key: 'label' }, title),
          h('span', { key: 'count', className: 'sa-spacer' }),
          h('span', { key: 'n' }, String(list.length)),
        ]),
        h('div', {
          key: 'list',
          className: 'sa-col-list',
          'data-over': overCol === id && dragId !== null ? 'true' : undefined,
        }, list.length === 0
          ? [h('div', { key: 'empty', className: 'sa-empty' }, overCol === id ? t('panel.dropHere') : emptyText)]
          : list.map(row => rowView(row, id))),
      ]);

      const panel = open ? h('div', {
        className: 'sa-panel',
        role: 'dialog',
        'aria-label': t('panel.title'),
        onDragOver: (event) => { if (dragId !== null) event.preventDefault(); },
        onDrop: (event) => { event.stopPropagation(); onDrop(event, 'mine'); },
      }, [
        h('div', { key: 'head', className: 'sa-head' }, [
          h('span', { key: 'title', className: 'sa-head-title' }, t('panel.title')),
          h('span', { key: 'sub', className: 'sa-head-sub' }, t('panel.subtitle')),
          h('span', { key: 'sp', className: 'sa-spacer' }),
          h('button', {
            key: 'import', type: 'button', className: 'sa-text-btn sa-import-btn', disabled: importing,
            title: t('panel.importFiles'), 'aria-label': t('panel.importFiles'),
            onClick: () => { pickImport(); },
          }, importing ? t('panel.importing') : `＋ ${t('panel.importFiles')}`),
          h('button', {
            key: 'all-on', type: 'button', className: 'sa-text-btn', disabled: counts.total === 0,
            onClick: () => dispatch({ kind: 'enable-all' }),
          }, t('panel.enableAll')),
          h('button', {
            key: 'all-off', type: 'button', className: 'sa-text-btn', disabled: counts.total === 0,
            onClick: () => dispatch({ kind: 'disable-all' }),
          }, t('panel.disableAll')),
          h('button', {
            key: 'clear', type: 'button', className: 'sa-text-btn', disabled: counts.total === 0,
            onClick: () => dispatch({ kind: 'clear' }),
          }, t('panel.clear')),
          h('button', {
            key: 'refresh', type: 'button', className: 'sa-icon-btn', disabled: loading,
            title: t('panel.refresh'), 'aria-label': t('panel.refresh'),
            onClick: () => { void refresh(); },
          }, '⟳'),
          h('button', {
            key: 'close', type: 'button', className: 'sa-icon-btn',
            title: t('panel.collapse'), 'aria-label': t('panel.collapse'),
            onClick: () => {
              setOpen(false);
              commit(applyAction(latest.current, { kind: 'collapsed', collapsed: true }));
            },
          }, '▾'),
        ]),
        h('div', { key: 'search', className: 'sa-search' }, [
          h('input', {
            key: 'q',
            type: 'search',
            value: query,
            placeholder: t('panel.search'),
            'aria-label': t('panel.search'),
            onChange: (event) => setQuery(event.target.value),
          }),
        ]),
        h('div', { key: 'body', className: 'sa-body' }, [
          column('available', t('panel.available'), availableFiltered, t('panel.emptyAvailable')),
          column('mine', t('panel.mine'), mineRows, t('panel.emptyMine')),
        ]),
        h('div', { key: 'foot', className: 'sa-foot' }, [
          h('span', { key: 'counts' }, t('panel.count', { total: counts.total, enabled: counts.enabled })),
          missingCount > 0 ? h('span', { key: 'missing', className: 'sa-flag' }, `${missingCount} · ${t('panel.missing')}`) : null,
          h('span', { key: 'sp', className: 'sa-spacer' }),
          error !== '' ? h('span', { key: 'err', className: 'sa-error', role: 'alert' }, error) : null,
          toast !== '' ? h('span', { key: 'toast', className: 'sa-toast', role: 'status' }, toast) : null,
        ]),
      ]) : null;

      return h('div', {
        className: 'sa-root',
      }, [
        h('style', { key: 'style' }, CSS),
        // 隐藏文件选择框：可看文件、可多选，浏览器原生（不触发 Electron 拖拽权限）。
        h('input', {
          key: 'file-input',
          ref: fileInputRef,
          type: 'file',
          multiple: true,
          accept: '.md,text/markdown',
          style: { display: 'none' },
          onChange: (event) => { void onFilesPicked(event); },
        }),
        pill,
        panel,
      ]);
    }

    /**
     * 面板外壳：负责拉数据、处理会话缺失、把 props 透传给视图。
     * @param {object} props dock 注入的运行时属性（含 sessionId 与 t）
     */
    function SkillAssistantPanel({ sessionId, t, useSessions }) {
      const cwd = useSessions((state) => (sessionId === undefined ? undefined : state.byId[sessionId]?.cwd));
      const [state, setState] = useState({ phase: 'loading', config: null, skills: [] });
      const [nonce, setNonce] = useState(0);

      useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId === '') {
          setState({ phase: 'no-session', config: null, skills: [] });
          return undefined;
        }
        let alive = true;
        setState(current => (current.phase === 'ready' ? current : { phase: 'loading', config: null, skills: [] }));
        const search = new URLSearchParams({ sessionId });
        if (typeof cwd === 'string' && cwd !== '') search.set('cwd', cwd);
        getJson(`catalog?${search.toString()}`).then(
          (body) => {
            if (!alive) return;
            setState({ phase: 'ready', config: body.config ?? null, skills: body.skills ?? [] });
          },
          (cause) => {
            if (!alive) return;
            setState({ phase: 'error', config: null, skills: [], error: String(cause?.message ?? cause) });
          },
        );
        return () => { alive = false; };
      }, [sessionId, cwd, nonce]);

      if (state.phase === 'no-session') {
        return h('div', { className: 'sa-root' }, [
          h('style', { key: 's' }, CSS),
          h('span', { className: 'sa-pill', title: t('panel.unknownSession') }, [
            h('span', { key: 'd', className: 'sa-dot', 'data-empty': 'true', 'aria-hidden': true }),
            h('span', { key: 'n' }, t('panel.title')),
          ]),
        ]);
      }
      if (state.phase === 'error') {
        return h('div', { className: 'sa-root' }, [
          h('style', { key: 's' }, CSS),
          h('button', {
            type: 'button',
            className: 'sa-pill',
            title: t('panel.loadFailed', { message: state.error }),
            onClick: () => setNonce(n => n + 1),
          }, [
            h('span', { key: 'd', className: 'sa-dot', 'data-empty': 'true', 'aria-hidden': true }),
            h('span', { key: 'n' }, `${t('panel.title')} · ${t('panel.retry')}`),
          ]),
        ]);
      }
      return h(PanelView, { sessionId, t, initial: state, key: `${sessionId}:${nonce}` });
    }

    const entry = {
      name: 'conversation.composer.dock',
      id: 'skill-assistant',
      order: 20,
      locale: NS,
    };

    return {
      inject: ['slots', 'locale', 'sessions'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'skill-assistant: dictionaries');
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register(entry, SkillAssistantPanel));
      },
    };
  },
});
