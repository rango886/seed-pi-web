import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { parse, compileScript } from '@vue/compiler-sfc';
import * as vue from 'vue';
import {
  parseRoute,
  buildRoute,
  parseAnchor,
  formatAnchor,
  slugifyHeading,
  toUrlFileParam,
  resolveUrlFileParam,
} from '../web/src/url-route.js';
import { findSessionById } from '../server/sessions.js';

test('url-route parses and builds session paths, anchors, and file tabs', () => {
  const r1 = parseRoute('http://localhost:8787/sessions/sess-123#entry-9/%E5%AE%89%E8%A3%85%E6%AD%A5%E9%AA%A4');
  assert.equal(r1.sessionId, 'sess-123');
  assert.deepEqual(r1.anchor, {
    raw: 'entry-9/安装步骤',
    entryId: 'entry-9',
    toolCallId: null,
    heading: '安装步骤',
    line: 0,
  });

  const r2 = parseRoute('http://localhost:8787/sessions/sess-123#tool-call_42');
  assert.equal(r2.anchor.toolCallId, 'call_42');
  assert.equal(r2.anchor.entryId, null);

  const r3 = parseRoute('http://localhost:8787/sessions/sess-123?file=web/src/App.vue&diff=working#L88');
  assert.equal(r3.sessionId, 'sess-123');
  assert.equal(r3.file, 'web/src/App.vue');
  assert.equal(r3.diff, 'working');
  assert.equal(r3.line, 88);

  const builtChat = buildRoute({ sessionId: 'sess-123', anchor: { entryId: 'entry-9', heading: '安装步骤' } });
  assert.equal(builtChat, '/sessions/sess-123#entry-9/%E5%AE%89%E8%A3%85%E6%AD%A5%E9%AA%A4');

  const builtFile = buildRoute({
    sessionId: 'sess-123',
    file: 'V:\\code\\repo\\web\\src\\App.vue',
    cwd: 'V:\\code\\repo',
    line: 42,
  });
  assert.equal(builtFile, '/sessions/sess-123?file=web%2Fsrc%2FApp.vue#L42');

  assert.equal(toUrlFileParam('V:\\code\\repo\\a\\b.js', 'V:\\code\\repo'), 'a/b.js');
  assert.equal(resolveUrlFileParam('a/b.js', 'V:\\code\\repo', '\\'), 'V:\\code\\repo\\a\\b.js');
  assert.equal(slugifyHeading('1. 安装 & 配置（Windows）'), '1-安装-配置（windows）');
  assert.equal(formatAnchor({ toolCallId: 'abc' }), 'tool-abc');
  assert.deepEqual(parseAnchor('#L15'), { raw: 'L15', entryId: null, toolCallId: null, heading: null, line: 15 });
});

test('TopStatus uses concise Chinese labels and never calls compact on click', async () => {
  const source = await fs.readFile(new URL('../web/src/components/TopStatus.vue', import.meta.url), 'utf8');
  const { descriptor } = parse(source);
  assert.doesNotMatch(source, /\bcompact\b/, 'TopStatus should not trigger compact');
  assert.match(descriptor.template.content, /@click="showSessionInfo\(\)"/);

  const compiled = compileScript(descriptor, { id: 'top-status-test' });
  const S = vue.reactive({
    stats: {
      tokens: { input: 1200, output: 3400, cacheRead: 80000, cacheWrite: 5000 },
      cost: 0.1234,
      latestCacheHitRate: 92.5,
    },
    state: { model: { contextWindow: 200000 } },
    messages: [],
  });
  const contextUsage = vue.ref({ tokens: 45000, contextWindow: 200000, percent: 22.5 });
  let openedInfo = 0;
  const context = vm.createContext({ Number, String, Math });
  const mod = new vm.SourceTextModule(compiled.content, { context });
  await mod.link(async (specifier) => {
    const exports = specifier === 'vue'
      ? vue
      : { S, showSessionInfo: () => { openedInfo++; }, contextUsage };
    const m = new vm.SyntheticModule(Object.keys(exports), function () {
      for (const [k, v] of Object.entries(exports)) this.setExport(k, v);
    }, { context });
    await m.link(() => { throw new Error('unexpected'); });
    await m.evaluate();
    return m;
  });
  await mod.evaluate();

  const scope = vue.effectScope();
  const state = scope.run(() => mod.namespace.default.setup({}, { expose() {} }));
  const texts = [...state.items.value.map((it) => `${it.label} ${it.value}`)];
  assert.deepEqual(texts, ['入 1.2k', '出 3.4k', '读 80k', '写 5.0k', '命中 92.5%', '费 $0.123', '上下文 22.5%/200k']);
  state.showSessionInfo();
  assert.equal(openedInfo, 1);
  scope.stop();
});

test('findSessionById resolves a session JSONL file from its header id', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'seed-pi-web-find-session-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, '2026-12-29_test.jsonl');
  const sid = `sid-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await fs.writeFile(file, JSON.stringify({ type: 'session', id: sid, cwd: dir, timestamp: new Date().toISOString() }) + '\n', 'utf8');

  const found = await findSessionById(sid, { roots: [dir] });
  assert.equal(found, file);
  const missing = await findSessionById('non-existent-session-id', { roots: [dir] });
  assert.equal(missing, null);
});

test('favicon background color persists in settings storage and updates link[rel~="icon"]', async () => {
  const source = await fs.readFile(new URL('../web/src/settings.js', import.meta.url), 'utf8');
  const storage = new Map();
  const iconLink = { rel: 'icon', type: 'image/svg+xml', href: '/pi.svg' };
  const styleProps = new Map();
  const documentMock = {
    head: { appendChild() {} },
    documentElement: {
      dataset: {},
      style: { setProperty: (k, v) => styleProps.set(k, v) },
    },
    querySelector: (sel) => (sel === 'link[rel~="icon"]' ? iconLink : null),
    createElement: () => iconLink,
  };
  const windowMock = {
    matchMedia: () => ({ matches: false, addEventListener() {} }),
  };
  const context = vm.createContext({
    window: windowMock,
    document: documentMock,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
    },
    Map,
    Set,
    String,
    Number,
    Math,
    JSON,
    parseInt,
    encodeURIComponent,
  });
  const mod = new vm.SourceTextModule(source, { context });
  await mod.link(async (specifier) => {
    const exports = specifier === 'vue' ? vue : { resetDiagramCache() {} };
    const m = new vm.SyntheticModule(Object.keys(exports), function () {
      for (const [k, v] of Object.entries(exports)) this.setExport(k, v);
    }, { context });
    await m.link(() => { throw new Error('unexpected'); });
    await m.evaluate();
    return m;
  });
  await mod.evaluate();

  const { UI, DEFAULTS, FAVICON_BG_PRESETS, normalizeHexColor, faviconFgOf, resetSettings } = mod.namespace;
  assert.equal(UI.faviconBg, '#ffffff');
  assert.ok(FAVICON_BG_PRESETS.length >= 6);
  assert.equal(normalizeHexColor('#ABC'), '#aabbcc');
  assert.equal(faviconFgOf('#ffffff'), '#171717');
  assert.equal(faviconFgOf('#2563eb'), '#ffffff');
  assert.match(decodeURIComponent(iconLink.href), /fill="#ffffff".*fill="#171717"/);

  UI.faviconBg = '#2563eb';
  await vue.nextTick();
  const saved = JSON.parse(storage.get('seed-pi-web-settings'));
  assert.equal(saved.faviconBg, '#2563eb');
  assert.match(decodeURIComponent(iconLink.href), /fill="#2563eb".*fill="#ffffff"/);

  resetSettings();
  await vue.nextTick();
  assert.equal(UI.faviconBg, DEFAULTS.faviconBg);
});
