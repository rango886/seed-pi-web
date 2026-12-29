import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import * as vue from 'vue';
import { parse, compileScript } from 'vue/compiler-sfc';
import { listSessions } from '../server/sessions.js';
import { createSessionSearch } from '../server/session-search.js';

function makeJsonl(entries) {
  return entries.map((e) => JSON.stringify(e)).join('\n') + '\n';
}

test('listSessions counts all visible outline items (users + text/error replies + toolCalls + other) and skips settings/system/pure-tool assistant turns', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'seed-count-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const projDir = path.join(root, 'proj');
  const sessDir = path.join(root, 'sessions', 'proj');
  await fs.mkdir(sessDir, { recursive: true });
  const file = path.join(sessDir, 's1.jsonl');

  await fs.writeFile(file, makeJsonl([
    { type: 'session', id: 's1', cwd: projDir, timestamp: '2026-01-01T00:00:00.000Z' },
    { type: 'model_change', id: 'm1', parentId: null, modelId: 'gpt-test', timestamp: '2026-01-01T00:00:01.000Z' },
    { type: 'thinking_level_change', id: 'th1', parentId: 'm1', thinkingLevel: 'high', timestamp: '2026-01-01T00:00:02.000Z' },
    { type: 'message', id: 'sys1', parentId: 'th1', timestamp: '2026-01-01T00:00:03.000Z', message: { role: 'system', content: 'system prompt' } },
    { type: 'message', id: 'u1', parentId: 'sys1', timestamp: '2026-01-01T00:00:04.000Z', message: { role: 'user', content: [{ type: 'text', text: '第一问' }] } },
    // 纯工具调用，无正文：不计入 assistantMessages，计入 2 个 toolCalls
    {
      type: 'message', id: 'a1', parentId: 'u1', timestamp: '2026-01-01T00:00:05.000Z',
      message: {
        role: 'assistant',
        stopReason: 'toolUse',
        content: [
          { type: 'toolCall', id: 'tc1', name: 'read', arguments: { path: 'a.js' } },
          { type: 'toolCall', id: 'tc2', name: 'bash', arguments: { command: 'npm test' } },
        ],
      },
    },
    { type: 'message', id: 'tr1', parentId: 'a1', timestamp: '2026-01-01T00:00:06.000Z', message: { role: 'toolResult', toolCallId: 'tc1', content: [{ type: 'text', text: 'ok' }] } },
    { type: 'message', id: 'tr2', parentId: 'tr1', timestamp: '2026-01-01T00:00:07.000Z', message: { role: 'toolResult', toolCallId: 'tc2', content: [{ type: 'text', text: 'ok' }] } },
    // 有正文 + 1 个工具调用
    {
      type: 'message', id: 'a2', parentId: 'tr2', timestamp: '2026-01-01T00:00:08.000Z',
      message: {
        role: 'assistant',
        stopReason: 'stop',
        content: [
          { type: 'text', text: '这是正文回答' },
          { type: 'toolCall', id: 'tc3', name: 'edit', arguments: { path: 'b.js' } },
        ],
      },
    },
    { type: 'message', id: 'sh1', parentId: 'a2', timestamp: '2026-01-01T00:00:09.000Z', message: { role: 'bashExecution', command: 'ls' } },
    { type: 'compaction', id: 'c1', parentId: 'sh1', summary: '压缩摘要', tokensBefore: 50000, firstKeptEntryId: 'u1', timestamp: '2026-01-01T00:00:10.000Z' },
    { type: 'message', id: 'u2', parentId: 'c1', timestamp: '2026-01-01T00:00:11.000Z', message: { role: 'user', content: '第二问' } },
  ]));

  const list1 = await listSessions({ cwd: null, roots: [path.join(root, 'sessions')] });
  assert.equal(list1.length, 1);
  assert.equal(list1[0].userMessages, 2);
  assert.equal(list1[0].assistantMessages, 1);
  assert.equal(list1[0].toolCalls, 3);
  assert.equal(list1[0].otherEntries, 2);
  assert.equal(list1[0].messages, 8);

  // 追加新回复后增量扫描正确累加
  await fs.appendFile(file, JSON.stringify({
    type: 'message', id: 'a3', parentId: 'u2', timestamp: '2026-01-01T00:00:12.000Z',
    message: { role: 'assistant', stopReason: 'error', errorMessage: 'boom', content: [] },
  }) + '\n');
  const list2 = await listSessions({ cwd: null, roots: [path.join(root, 'sessions')] });
  assert.equal(list2[0].assistantMessages, 2);
  assert.equal(list2[0].messages, 9);
});

test('createSessionSearch extracts clean text, ignores system/base64/escapes, supports tool toggle, and works with both rg and Node fallback', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'seed-search-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sessDir = path.join(root, 'sessions');
  await fs.mkdir(sessDir, { recursive: true });

  const f1 = path.join(sessDir, 'one.jsonl');
  const f2 = path.join(sessDir, 'two.jsonl');
  const hugeImg = Buffer.alloc(12 * 1024, 65).toString('base64');

  await fs.writeFile(f1, makeJsonl([
    { type: 'session', id: 's1', cwd: 'C:\\repo\\alpha', timestamp: '2026-01-01T00:00:00.000Z' },
    { type: 'message', id: 'sys001', parentId: null, timestamp: '2026-01-01T00:00:01.000Z', message: { role: 'system', content: 'ONLY_IN_SYSTEM_PROMPT_SECRET' } },
    {
      type: 'message', id: 'u101', parentId: 'sys001', timestamp: '2026-01-01T00:00:02.000Z',
      message: {
        role: 'user',
        content: [
          { type: 'text', text: '请帮我检查 C:\\Users\\rango\\live2d-forge 里的 "atlas" 配置' },
          { type: 'image', mimeType: 'image/png', data: hugeImg },
        ],
      },
    },
    {
      type: 'message', id: 'a101', parentId: 'u101', timestamp: '2026-01-01T00:00:03.000Z',
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: '我看了下，建议采用分阶段拆分方案。' },
          { type: 'toolCall', id: 'call_read_1', name: 'read', arguments: { path: 'src/atlas-loader.js' } },
        ],
      },
    },
    {
      type: 'message', id: 'tr101', parentId: 'a101', timestamp: '2026-01-01T00:00:04.000Z',
      message: { role: 'toolResult', toolCallId: 'call_read_1', content: [{ type: 'text', text: 'TOOL_STDOUT_NEEDLE_999' }] },
    },
  ]));

  await fs.writeFile(f2, makeJsonl([
    { type: 'session', id: 's2', cwd: 'C:\\repo\\beta', timestamp: '2026-01-02T00:00:00.000Z' },
    { type: 'message', id: 'u201', parentId: null, timestamp: '2026-01-02T00:00:01.000Z', message: { role: 'user', content: '只是普通问候' } },
  ]));

  const sessions = [
    { file: f1, cwd: 'C:\\repo\\alpha', title: 'Alpha', modified: '2026-01-01T00:00:10.000Z', messages: 3 },
    { file: f2, cwd: 'C:\\repo\\beta', title: 'Beta', modified: '2026-01-02T00:00:10.000Z', messages: 1 },
  ];

  // 测试纯 Node 引擎 + 自动探测引擎（若环境有 rg 则实测 rg）
  const engines = [
    { name: 'node', search: createSessionSearch({ indexDir: path.join(root, 'idx-node'), rgBin: null }) },
    { name: 'auto', search: createSessionSearch({ indexDir: path.join(root, 'idx-auto') }) },
  ];

  for (const { name, search } of engines) {
    // 1. 不应命中 system prompt 或 entryId
    const sysRes = await search.searchSessions({ query: 'ONLY_IN_SYSTEM_PROMPT_SECRET', sessions });
    assert.equal(sysRes.results.length, 0, `${name}: system prompt must not match`);
    const idRes = await search.searchSessions({ query: 'u101', sessions });
    assert.equal(idRes.results.length, 0, `${name}: entryId must not match`);

    // 2. 反斜杠路径与双引号（原始 JSONL 里是被转义的）应准确命中
    const pathRes = await search.searchSessions({ query: 'C:\\Users\\rango\\live2d-forge "atlas"', sessions });
    assert.equal(pathRes.results.length, 1, `${name}: unescaped Windows path + quotes should match`);
    assert.equal(pathRes.results[0].file, f1);
    assert.equal(pathRes.results[0].entryId, 'u101');
    assert.equal(pathRes.results[0].role, 'user');

    // 3. 跨消息多词 AND 匹配
    const multiRes = await search.searchSessions({ query: 'live2d-forge 拆分方案', sessions });
    assert.equal(multiRes.results.length, 1, `${name}: cross-message AND should match`);
    assert.equal(multiRes.results[0].matchCount, 2);

    // 4. 工具调用摘要默认可搜，但工具输出仅在 includeTools=true 时命中
    const callRes = await search.searchSessions({ query: 'atlas-loader.js', sessions });
    assert.equal(callRes.results.length, 1, `${name}: toolCall summary should match by default`);
    assert.equal(callRes.results[0].toolCallId, 'call_read_1');

    const toolOff = await search.searchSessions({ query: 'TOOL_STDOUT_NEEDLE_999', sessions, includeTools: false });
    assert.equal(toolOff.results.length, 0, `${name}: tool output excluded by default`);

    const toolOn = await search.searchSessions({ query: 'TOOL_STDOUT_NEEDLE_999', sessions, includeTools: true });
    assert.equal(toolOn.results.length, 1, `${name}: tool output matched when includeTools=true`);
    assert.equal(toolOn.results[0].toolCallId, 'call_read_1');
    assert.equal(toolOn.results[0].role, 'tool_out');
  }

  // 5. 增量追加新消息后立即搜到，removeFile 清理缓存
  const nodeSearch = engines[0].search;
  await fs.appendFile(f2, JSON.stringify({
    type: 'message', id: 'u202', parentId: 'u201', timestamp: '2026-01-02T00:00:05.000Z',
    message: { role: 'user', content: '增量新增的关键词 INCREMENTAL_TOKEN' },
  }) + '\n');
  const incRes = await nodeSearch.searchSessions({ query: 'INCREMENTAL_TOKEN', sessions });
  assert.equal(incRes.results.length, 1);
  assert.equal(incRes.results[0].file, f2);
  assert.equal(incRes.results[0].entryId, 'u202');

  await nodeSearch.removeFile(f2);
  const idxFiles = await fs.readdir(nodeSearch.indexDir);
  assert.ok(idxFiles.every((n) => n.endsWith('.json') || n.endsWith('.txt')));
});

async function setupSfc(t, file, { props = {}, imports = {}, storage = null, timers = { setTimeout, clearTimeout } } = {}) {
  const source = await fs.readFile(new URL('../web/src/components/' + file, import.meta.url), 'utf8');
  const code = compileScript(parse(source).descriptor, { id: 'test-' + file }).content;
  const noop = () => {};
  const ctx = {
    console,
    CSS: { escape: String },
    requestAnimationFrame: (cb) => (cb(), 1),
    cancelAnimationFrame: noop,
    window: { innerWidth: 1200, innerHeight: 800, addEventListener: noop, removeEventListener: noop },
    ...timers,
  };
  if (storage) ctx.localStorage = storage;
  const context = vm.createContext(ctx);
  const mod = new vm.SourceTextModule(code, { context });
  await mod.link(async (name) => {
    const values = name === 'vue' ? { ...vue, onMounted: noop, onUnmounted: noop }
      : name.endsWith('.vue') ? { default: {} } : imports[name];
    assert.ok(values, 'missing mock: ' + name);
    return new vm.SyntheticModule(Object.keys(values), function () {
      for (const [k, v] of Object.entries(values)) this.setExport(k, v);
    }, { context });
  });
  await mod.evaluate();
  const events = [];
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  const state = scope.run(() => mod.namespace.default.setup(props, { expose: noop, emit: (...args) => events.push(args) }));
  return { state, events };
}

test('ChatOutline defaults to no-tools, switches across no-tools/user/all, filters by query, and jumps to tools', async (t) => {
  const map = new Map();
  const storage = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) };
  const S = vue.reactive({
    tools: {
      tc1: { status: 'done' },
      tc2: { status: 'error' },
    },
    messages: [
      { _k: 1, _entryId: 'u1', role: 'user', content: [{ type: 'text', text: '第一个问题' }] },
      { _k: 2, _entryId: 'a1', role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'tc1', name: 'read', arguments: { path: 'src/app.js' } }] },
      {
        _k: 3, _entryId: 'a2', role: 'assistant', stopReason: 'stop',
        content: [
          { type: 'text', text: '这是分析结论' },
          { type: 'toolCall', id: 'tc2', name: 'bash', arguments: { command: 'npm test' } },
        ],
      },
      { _k: 4, _entryId: 'sh1', role: 'bashExecution', command: 'git status', exitCode: 0 },
      { _k: 5, _entryId: 'u2', role: 'user', content: [{ type: 'text', text: '第二个问题' }] },
    ],
  });

  let jumpedEl = null;
  let scrollTop = 0;
  const toolEl = {
    getBoundingClientRect: () => ({ top: 420 }),
    classList: { add() {}, remove() {} },
    offsetWidth: 100,
  };
  const sc = vue.markRaw({
    scrollHeight: 2000,
    clientHeight: 600,
    get scrollTop() { return scrollTop; },
    set scrollTop(v) { scrollTop = v; },
    scrollTo({ top }) { scrollTop = top; },
    getBoundingClientRect: () => ({ top: 0 }),
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll: () => [],
    querySelector: (sel) => (sel.includes('tool:tc2') ? (jumpedEl = toolEl) : null),
  });

  const { state: s, events } = await setupSfc(t, 'ChatOutline.vue', {
    props: { scroller: sc },
    storage,
    imports: {
      '../store.js': { S, setRouteAnchor() {}, buildShareUrl: () => '', toast() {} },
      '../util.js': {
        textOf: (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : ''),
        splitAttachments: (text) => ({ text, attachments: [] }),
      },
    },
  });

  // 默认模式是无工具，跳过纯调工具的 a1，保留 u1 / a2 / sh1 / u2
  assert.equal(s.filterMode.value, 'no-tools');
  assert.equal(s.totalCount.value, 6, 'all items = 2 users + 1 reply + 2 tools + 1 bash');
  assert.deepEqual([...s.items.value.map((x) => x.kind)], ['user', 'assistant', 'bash', 'user']);

  // 切换到“用户问题”
  s.setFilter('user');
  assert.equal(map.get('seed-pi-web-outline-filter'), 'user');
  assert.deepEqual([...s.items.value.map((x) => x.text)], ['第一个问题', '第二个问题']);

  // 切换到“全部”：展开 2 个工具调用，包含失败状态
  s.setFilter('all');
  assert.equal(s.items.value.length, 6);
  const bashTool = s.items.value.find((x) => x.toolCallId === 'tc2');
  assert.equal(bashTool.roleLabel, 'bash');
  assert.equal(bashTool.text, 'npm test');
  assert.equal(bashTool.isError, true);

  // 搜索过滤
  s.searchQuery.value = 'app.js';
  assert.equal(s.items.value.length, 1);
  assert.equal(s.items.value[0].toolCallId, 'tc1');
  s.searchQuery.value = '';

  // 跳转到工具卡片
  await s.jump(bashTool);
  assert.equal(jumpedEl, toolEl);
  assert.deepEqual(events, [['jump']]);
  assert.equal(scrollTop, 408);

  // 图钉固定保持打开
  assert.equal(s.open.value, false);
  s.togglePin();
  assert.equal(s.open.value, true);
});

test('SessionSearchModal triggers debounced full-text search and passes entryId/toolCallId on openSession', async (t) => {
  const S = vue.reactive({ cwd: '/repo', agents: [], sessions: [{ file: '/s/1', title: 'Alpha', cwd: '/repo', modified: '2026-01-01T00:00:00Z' }] });
  const view = vue.reactive({ searchOpen: true, settingsOpen: false });
  const opened = [];
  const calls = [];
  let timerCb = null;
  const { state: s } = await setupSfc(t, 'SessionSearchModal.vue', {
    timers: {
      setTimeout: (cb) => { timerCb = cb; return 1; },
      clearTimeout: () => { timerCb = null; },
    },
    imports: {
      '../store.js': { S, openSession: (...args) => opened.push(args), newSession() {}, newTempSession() {}, openDirPicker() {} },
      '../settings.js': { UI: { tempShow: false }, view, closeDrawer() {} },
      '../api.js': {
        http: {
          get: async (url, query) => {
            calls.push({ url, query });
            if (url === '/api/sessions/search') {
              return {
                engine: 'rg',
                results: [{ file: '/s/2', cwd: '/other', title: 'Other Chat', snippet: '命中了 foo 关键词', role: 'assistant', entryId: 'e42', toolCallId: 'tc9', matchCount: 3 }],
              };
            }
            return S.sessions;
          },
        },
      },
      '../util.js': { normPath: (p) => (p || '').toLowerCase() },
    },
  });

  s.query.value = 'foo';
  await vue.nextTick();
  assert.ok(timerCb, 'schedules debounced search');
  timerCb();
  await Promise.resolve();
  await Promise.resolve();
  await vue.nextTick();
  assert.equal(calls.at(-1).url, '/api/sessions/search');
  assert.equal(calls.at(-1).query.includeTools, 0);

  const hitSec = s.sections.value.find((sec) => sec.title === '内容匹配');
  assert.ok(hitSec);
  assert.equal(hitSec.items.length, 1);
  assert.deepEqual(
    JSON.parse(JSON.stringify(s.highlightParts(hitSec.items[0].snippet))),
    [{ text: '命中了 ', hit: false }, { text: 'foo', hit: true }, { text: ' 关键词', hit: false }],
  );

  s.runItem(hitSec.items[0]);
  assert.deepEqual(JSON.parse(JSON.stringify(opened)), [['/s/2', { entryId: 'e42', toolCallId: 'tc9' }]]);
});

test('SessionTooltip turnsText shows detailed breakdown alongside unified total', async (t) => {
  const { state: s } = await setupSfc(t, 'SessionTooltip.vue', {
    props: { tip: null },
    imports: {
      '../util.js': { fmtSize: String, levelName: String },
    },
  });
  assert.equal(
    s.turnsText({ userMessages: 2, assistantMessages: 1, toolCalls: 3, otherEntries: 2, messages: 8 }),
    '2 轮提问 · 1 条回复 · 3 次工具 · 2 条其他（共 8 条）',
  );
  assert.equal(s.turnsText({ unsaved: true }), '未保存的新对话');
});
