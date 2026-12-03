import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ACTIVE_TTL_MS,
  EXTERNAL_PROVIDER,
  EXTERNAL_RANK,
  addOrMoveToEnd,
  applyAction,
  availableRows,
  catalogEntry,
  emptyConfig,
  externalCandidate,
  externalDefinition,
  filterSummaryForSession,
  hiddenNames,
  matchAgentSession,
  mergeRows,
  moveTo,
  normalizeRelPath,
  parseSkillFrontmatter,
  proxyCandidate,
  rememberScope,
  removeId,
  sanitizeConfig,
  sessionOfScope,
  shouldFilterFor,
  summaryCounts,
  tagsOf,
  toSkillRow,
  toWireConfig,
  validateImportPayload,
} from '../lib/core.js';

const cat = [
  { name: 'docx', description: 'Word 文档', source: 'bundled', path: 'a/SKILL.md', invocation: { modelInvocable: true, userInvocable: true }, metadata: { tags: ['office', ' docs ', 'office'] } },
  { name: 'xlsx', description: 'Excel 表格', source: 'user-agents', path: 'b/SKILL.md', invocation: { modelInvocable: true, userInvocable: true } },
  { name: 'project-dialogue', description: '沟通规程', source: 'project-dsh', path: 'c/SKILL.md', invocation: { modelInvocable: false, userInvocable: true } },
];

test('emptyConfig 默认收起（collapsed=true，面板默认不展开）', () => {
  assert.equal(emptyConfig('s').collapsed, true);
});

test('tagsOf 兼容数组、逗号串、非法值', () => {
  assert.deepEqual(tagsOf({ tags: ['office', ' docs ', 'office'] }), ['office', 'docs']);
  assert.deepEqual(tagsOf({ tags: 'a，b, c' }), ['a', 'b', 'c']);
  assert.deepEqual(tagsOf({}), []);
  assert.deepEqual(tagsOf(null), []);
  assert.deepEqual(tagsOf({ tags: [1, null, 'ok'] }), ['ok']);
});

test('toSkillRow 映射来源、invocation、缺失字段', () => {
  const row = toSkillRow(cat[2]);
  assert.equal(row.id, 'project-dialogue');
  assert.equal(row.type, 'project');
  assert.equal(row.sourceLabel, 'project-dsh');
  assert.equal(row.source, 'filesystem');
  assert.equal(row.disabledModelInvocation, true);
  assert.equal(row.enabled, true);
  assert.equal(row.note, '');
  const runtime = toSkillRow({ name: 'x', description: 'd', source: 'runtime' });
  assert.equal(runtime.source, 'registry');
  assert.equal(runtime.path, '');
});

test('toSkillRow 叠加本地覆盖，missing 行不丢用户选择', () => {
  const row = toSkillRow(cat[0], { id: 'docx', enabled: false, note: '常用' });
  assert.equal(row.enabled, false);
  assert.equal(row.note, '常用');
  const { rows, missingCount } = mergeRows(
    { sessionId: 's', items: [{ id: 'docx', enabled: true, note: '' }, { id: 'gone', enabled: false, note: 'x' }] },
    cat,
  );
  assert.equal(missingCount, 1);
  assert.equal(rows[1].id, 'gone');
  assert.equal(rows[1].missing, true);
  assert.equal(rows[1].note, 'x');
});

test('mergeRows 保持配置顺序而不是目录顺序', () => {
  const { rows } = mergeRows(
    { sessionId: 's', items: [{ id: 'xlsx', enabled: true }, { id: 'docx', enabled: true }] },
    cat,
  );
  assert.deepEqual(rows.map(r => r.id), ['xlsx', 'docx']);
});

test('availableRows 只给未加入的条目', () => {
  const rows = availableRows(cat, { sessionId: 's', items: [{ id: 'docx', enabled: true }] });
  assert.deepEqual(rows.map(r => r.id), ['xlsx', 'project-dialogue']);
});

test('summaryCounts 统计启用数', () => {
  assert.deepEqual(summaryCounts([{ enabled: true }, { enabled: false }, { enabled: true }]), { total: 3, enabled: 2, disabled: 1 });
  assert.deepEqual(summaryCounts([]), { total: 0, enabled: 0, disabled: 0 });
});

test('addOrMoveToEnd：新增追加、已存在移到底部', () => {
  const first = addOrMoveToEnd([], 'docx');
  assert.deepEqual(first.ids, ['docx']);
  assert.equal(first.inserted, true);
  const second = addOrMoveToEnd(['docx', 'xlsx'], 'docx');
  assert.deepEqual(second.ids, ['xlsx', 'docx']);
  assert.equal(second.inserted, false);
  assert.equal(second.previousIndex, 0);
});

test('moveTo 排序并夹紧下标', () => {
  assert.deepEqual(moveTo(['a', 'b', 'c'], 'c', 0), ['c', 'a', 'b']);
  assert.deepEqual(moveTo(['a', 'b', 'c'], 'a', 99), ['b', 'c', 'a']);
  assert.deepEqual(moveTo(['a', 'b'], 'zzz', 0), ['a', 'b']);
});

test('removeId 过滤', () => {
  assert.deepEqual(removeId(['a', 'b'], 'a'), ['b']);
});

test('applyAction：add / 二次添加 / toggle / note / reorder / remove', () => {
  let config = emptyConfig('s1', 1);
  config = applyAction(config, { kind: 'add', id: 'docx' }, 2);
  config = applyAction(config, { kind: 'add', id: 'xlsx' }, 3);
  assert.deepEqual(config.items.map(i => i.id), ['docx', 'xlsx']);
  assert.equal(config.updatedAt, 3);

  // 二次添加：移动到底部，不复制，保留已有覆盖
  config = applyAction(config, { kind: 'toggle', id: 'docx', enabled: false }, 4);
  config = applyAction(config, { kind: 'add', id: 'docx' }, 5);
  assert.deepEqual(config.items.map(i => i.id), ['xlsx', 'docx']);
  assert.equal(config.items[1].enabled, false);

  config = applyAction(config, { kind: 'note', id: 'docx', note: '常用' }, 6);
  assert.equal(config.items[1].note, '常用');

  config = applyAction(config, { kind: 'reorder', id: 'docx', targetIndex: 0 }, 7);
  assert.deepEqual(config.items.map(i => i.id), ['docx', 'xlsx']);

  config = applyAction(config, { kind: 'remove', id: 'xlsx' }, 8);
  assert.deepEqual(config.items.map(i => i.id), ['docx']);
});

test('applyAction：非法 id 被忽略，不污染配置', () => {
  const config = applyAction(emptyConfig('s', 0), { kind: 'add', id: 'Bad Name' }, 1);
  assert.deepEqual(config.items, []);
});

test('applyAction：collapsed / 全开全关 / 清空，且不改入参', () => {
  const original = applyAction(applyAction(emptyConfig('s', 0), { kind: 'add', id: 'docx' }, 1), { kind: 'add', id: 'xlsx' }, 2);
  const disabled = applyAction(original, { kind: 'disable-all' }, 3);
  assert.deepEqual(disabled.items.map(i => i.enabled), [false, false]);
  assert.deepEqual(original.items.map(i => i.enabled), [true, true]);
  assert.equal(applyAction(original, { kind: 'collapsed', collapsed: true }, 4).collapsed, true);
  assert.deepEqual(applyAction(original, { kind: 'clear' }, 5).items, []);
  assert.deepEqual(applyAction(original, { kind: 'nope' }, 6).items, original.items);
});

test('applyAction：note 截断到 500 字', () => {
  const long = 'x'.repeat(900);
  const config = applyAction(applyAction(emptyConfig('s'), { kind: 'add', id: 'docx' }), { kind: 'note', id: 'docx', note: long });
  assert.equal(config.items[0].note.length, 500);
});

test('sanitizeConfig：拒绝坏输入、去重、过滤非法 id', () => {
  assert.equal(sanitizeConfig(null, 's').ok, false);
  assert.equal(sanitizeConfig({}, '').ok, false);
  assert.equal(sanitizeConfig({}, 'has space').ok, false);

  const ok = sanitizeConfig({
    sessionId: 's',
    items: [
      { id: 'docx', enabled: false, note: 'n' },
      { id: 'docx', enabled: true },
      { id: 'BAD ID' },
      null,
      { id: 'xlsx' },
    ],
    collapsed: true,
    updatedAt: 42,
  }, 's');
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.config.items, [
    { id: 'docx', enabled: false, note: 'n' },
    { id: 'xlsx', enabled: true, note: '' },
  ]);
  assert.equal(ok.config.collapsed, true);
  assert.equal(ok.config.updatedAt, 42);
  assert.equal(ok.config.sessionId, 's');
});

test('sanitizeConfig：接受 DSH 风格会话 id，并以入参 sessionId 为准', () => {
  const parsed = sanitizeConfig({ sessionId: 'other', items: [{ id: 'docx' }] }, 'sess-1A.2:x');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.config.sessionId, 'sess-1A.2:x');
});

test('filterSummaryForSession：空配置不过滤，关闭的隐藏，未列入的保留', () => {
  assert.deepEqual(filterSummaryForSession(cat, null), cat);
  assert.deepEqual(filterSummaryForSession(cat, { sessionId: 's', items: [] }), cat);

  const filtered = filterSummaryForSession(cat, { sessionId: 's', items: [{ id: 'docx', enabled: false }] });
  assert.deepEqual(filtered.map(s => s.name), ['xlsx', 'project-dialogue']);

  const keep = filterSummaryForSession(cat, { sessionId: 's', items: [{ id: 'docx', enabled: true }] });
  assert.deepEqual(keep.map(s => s.name), ['docx', 'xlsx', 'project-dialogue']);
});

test('hiddenNames 只挑出被关闭的条目，其它保持原样', () => {
  assert.deepEqual([...hiddenNames(cat, { sessionId: 's', items: [{ id: 'docx', enabled: false }] })], ['docx']);
  assert.deepEqual([...hiddenNames(cat, { sessionId: 's', items: [{ id: 'docx', enabled: true }] })], []);
  assert.deepEqual([...hiddenNames(cat, { sessionId: 's', items: [{ id: 'docx', enabled: false }, { id: 'xlsx', enabled: false }] })], ['docx', 'xlsx']);
});

test('rememberScope 只把唯一报活会话的 scope 认领一次', () => {
  const active = new Map([['s1', 1000]]);
  const scopes = new Map();
  const agent = { name: 'agent' };
  assert.equal(rememberScope(active, scopes, agent, 1000), 's1');
  assert.equal(scopes.get('s1'), agent);
  // 同一个 scope 再问，仍返回 s1（未过期）
  assert.equal(rememberScope(active, scopes, agent, 2000), 's1');
  // 过期后返回 undefined
  assert.equal(rememberScope(active, scopes, agent, 1000 + 90_001), undefined);
  // 非对象 scope 直接忽略
  assert.equal(rememberScope(active, scopes, undefined, 1000), undefined);
  assert.equal(rememberScope(active, scopes, null, 1000), undefined);
});

test('rememberScope 有多个报活会话时不认领', () => {
  const now = 5000;
  const active = new Map([['s1', now], ['s2', now]]);
  const scopes = new Map();
  assert.equal(rememberScope(active, scopes, { a: 1 }, now), undefined);
});

test('matchAgentSession 按对象身份把 scope 解析成会话 id', () => {
  const a1 = { id: 'session-a' };
  const a2 = { id: 'session-b' };
  const agents = [a1, a2];
  assert.equal(matchAgentSession(agents, a2), 'session-b');
  assert.equal(matchAgentSession(agents, a1), 'session-a');
  // 不在列表里的对象、非对象、空 id 都不命中
  assert.equal(matchAgentSession(agents, { id: 'session-x' }), undefined);
  assert.equal(matchAgentSession(agents, undefined), undefined);
  assert.equal(matchAgentSession(agents, null), undefined);
  assert.equal(matchAgentSession([{ id: '' }], { id: '' }), undefined);
  assert.equal(matchAgentSession(undefined, a1), undefined);
});

test('sessionOfScope 反向查已登记的 scope', () => {
  const agent = { id: 1 };
  const scopes = new Map([['s1', agent]]);
  assert.equal(sessionOfScope(scopes, agent), 's1');
  assert.equal(sessionOfScope(scopes, { id: 2 }), undefined);
  assert.equal(sessionOfScope(scopes, null), undefined);
});

test('shouldFilterFor 只在活跃会话确实关掉了某个 skill 时生效', () => {
  assert.equal(shouldFilterFor('s', { items: [{ id: 'docx', enabled: false }] }), true);
  assert.equal(shouldFilterFor('s', { items: [] }), false);
  assert.equal(shouldFilterFor('s', { items: [{ id: 'docx', enabled: true }] }), false);
  assert.equal(shouldFilterFor(undefined, { items: [{ id: 'docx', enabled: false }] }), false);
  assert.equal(shouldFilterFor('', { items: [{ id: 'docx', enabled: false }] }), false);
  assert.equal(shouldFilterFor('s', null), false);
  assert.equal(ACTIVE_TTL_MS, 90_000);
});

test('toWireConfig 裁掉多余字段', () => {
  assert.deepEqual(
    toWireConfig({ sessionId: 's', items: [{ id: 'docx', enabled: true, note: '', extra: 1 }], collapsed: false, updatedAt: 9 }),
    { sessionId: 's', items: [{ id: 'docx', enabled: true, note: '' }], collapsed: false, updatedAt: 9 },
  );
});

test('catalogEntry 带上面板需要的元数据', () => {
  const entry = catalogEntry(cat[0], { items: [{ id: 'docx', enabled: false, note: 'n' }] });
  assert.equal(entry.name, 'docx');
  assert.equal(entry.enabled, false);
  assert.equal(entry.note, 'n');
  assert.equal(entry.modelInvocable, true);
  assert.equal(entry.type, 'bundled');
  assert.deepEqual(entry.tags, ['office', 'docs']);
});

// 回归：DSH 注册表要求 provider 返回的候选 provider 字段严格等于注册名，
// 否则报 "returned skill … for provider filesystem" 导致整个会话崩溃。
// 同时候选必须禁用调用，否则同名覆盖后仍会出现在模型目录里（关闭开关无效）。
test('proxyCandidate 覆写 provider 并强制禁用调用', () => {
  const summary = {
    name: 'xlsx', description: 'Excel 表格', source: 'user-agents',
    invocation: { modelInvocable: true, userInvocable: true },
    provider: 'filesystem', rank: 100, path: 'b/SKILL.md', metadata: { tags: ['office'] },
  };
  const candidate = proxyCandidate(summary, 'skill-assistant', 1);
  assert.equal(candidate.provider, 'skill-assistant');
  assert.notEqual(candidate.provider, 'filesystem');
  assert.equal(candidate.name, 'xlsx');
  assert.equal(candidate.rank, 1);
  assert.equal(candidate.source, 'user-agents');
  assert.deepEqual(candidate.locator, { name: 'xlsx' });
  assert.equal(candidate.path, 'b/SKILL.md');
  // 关键：invocation 必须被强制为不可调用（模型与用户都不可），才能真的隐藏。
  assert.deepEqual(candidate.invocation, { modelInvocable: false, userInvocable: false });
  assert.equal('whenToUse' in candidate, false);
  assert.equal('resourceBase' in candidate, false);
});

test('proxyCandidate 保留存在的 whenToUse/resourceBase', () => {
  const candidate = proxyCandidate(
    { name: 'docx', description: 'd', source: 'bundled', invocation: { modelInvocable: true, userInvocable: true }, provider: 'filesystem', whenToUse: 'w', resourceBase: '/r' },
    'skill-assistant', 1,
  );
  assert.equal(candidate.whenToUse, 'w');
  assert.equal(candidate.resourceBase, '/r');
  assert.equal(candidate.provider, 'skill-assistant');
  assert.deepEqual(candidate.invocation, { modelInvocable: false, userInvocable: false });
});

// ---- 外部 skill 相关 ----

test('parseSkillFrontmatter 解析 name/description/whenToUse/body', () => {
  const text = ['---', 'name: my-skill', 'description: 我的技能', 'whenToUse: 需要时使用', '---', '', '# 标题', '', '正文内容'].join('\n');
  const parsed = parseSkillFrontmatter(text);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.frontmatter.name, 'my-skill');
  assert.equal(parsed.frontmatter.description, '我的技能');
  assert.equal(parsed.frontmatter.whenToUse, '需要时使用');
  assert.match(parsed.body, /# 标题/);
});

test('parseSkillFrontmatter 无 frontmatter 时整篇为 body', () => {
  const parsed = parseSkillFrontmatter('# 纯正文');
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.frontmatter, {});
  assert.match(parsed.body, /纯正文/);
});

test('parseSkillFrontmatter 未闭合 frontmatter 报错', () => {
  const parsed = parseSkillFrontmatter('---\nname: x\n# 没有闭合');
  assert.equal(parsed.ok, false);
});

test('normalizeRelPath 拒绝绝对路径与 .. 穿越', () => {
  assert.equal(normalizeRelPath('/etc/passwd'), '');
  assert.equal(normalizeRelPath('C:\\x\\y'), '');
  assert.equal(normalizeRelPath('a/../../b'), '');
  assert.equal(normalizeRelPath('a\\b\\c.txt'), 'a/b/c.txt');
  assert.equal(normalizeRelPath('./a/./b'), 'a/b');
});

test('validateImportPayload 从 frontmatter 推断 name 并接受文件夹结构', () => {
  const skillMd = ['---', 'name: demo-skill', 'description: 演示', '---', '正文'].join('\n');
  const payload = {
    skill: {
      files: [
        { path: 'demo-skill/SKILL.md', contentBase64: Buffer.from(skillMd).toString('base64') },
        { path: 'demo-skill/assets/a.txt', contentBase64: Buffer.from('hi').toString('base64') },
      ],
    },
  };
  const parsed = validateImportPayload(payload);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.name, 'demo-skill');
  assert.equal(parsed.files.length, 2);
});

test('validateImportPayload 拒绝缺少 SKILL.md', () => {
  const parsed = validateImportPayload({ skill: { name: 'x-skill', files: [{ path: 'a.txt', contentBase64: 'aGk=' }] } });
  assert.equal(parsed.ok, false);
});

test('validateImportPayload 拒绝非法 name', () => {
  const skillMd = ['---', 'name: Bad Name', 'description: d', '---', 'x'].join('\n');
  const parsed = validateImportPayload({ skill: { files: [{ path: 'SKILL.md', contentBase64: Buffer.from(skillMd).toString('base64') }] } });
  assert.equal(parsed.ok, false);
});

test('externalCandidate 构造合法候选（provider 名/rank/invocation）', () => {
  const skillMd = ['---', 'name: demo-skill', 'description: 演示', '---', '正文'].join('\n');
  const candidate = externalCandidate({ name: 'demo-skill', dir: '/managed/demo-skill' }, skillMd);
  assert.equal(candidate.name, 'demo-skill');
  assert.equal(candidate.provider, EXTERNAL_PROVIDER);
  assert.equal(candidate.rank, EXTERNAL_RANK);
  assert.deepEqual(candidate.invocation, { modelInvocable: true, userInvocable: true });
  assert.equal(candidate.locator.name, 'demo-skill');
  assert.equal(candidate.locator.dir, '/managed/demo-skill');
});

test('externalCandidate 缺 description 返回 null', () => {
  const skillMd = ['---', 'name: demo-skill', '---', 'x'].join('\n');
  assert.equal(externalCandidate({ name: 'demo-skill', dir: '/d' }, skillMd), null);
});

test('externalDefinition 返回带正文的完整 skill', () => {
  const skillMd = ['---', 'name: demo-skill', 'description: 演示', '---', '# 标题', '正文内容'].join('\n');
  const candidate = externalCandidate({ name: 'demo-skill', dir: '/d' }, skillMd);
  const def = externalDefinition(candidate, skillMd);
  assert.equal(def.name, 'demo-skill');
  assert.equal(def.provider, EXTERNAL_PROVIDER);
  assert.match(def.content, /正文内容/);
});

test('toSkillRow 标记 external 来源', () => {
  const row = toSkillRow({ name: 'e', description: 'd', source: 'custom', provider: EXTERNAL_PROVIDER, invocation: { modelInvocable: true, userInvocable: true } });
  assert.equal(row.external, true);
  const inner = toSkillRow({ name: 'i', description: 'd', source: 'bundled', provider: 'filesystem', invocation: { modelInvocable: true, userInvocable: true } });
  assert.equal(inner.external, false);
});

