import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs/promises';
import * as vue from 'vue';
import { parse, compileScript } from 'vue/compiler-sfc';
import { useBlockDisplay, DISPLAY_MODES } from '../web/src/block-display.js';

async function settings(t, saved = {}, link = {}) {
  const values = new Map();
  let diagramResets = 0;
  const storage = new Map([['seed-pi-web-settings', JSON.stringify(saved)]]);
  const root = { dataset: {}, style: { setProperty: (k, v) => values.set(k, v) } };
  const context = vm.createContext({
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
    window: { matchMedia: () => ({ matches: false, addEventListener() {} }) },
    document: { documentElement: root, querySelector: () => link },
  });
  const source = await fs.readFile(new URL('../web/src/settings.js', import.meta.url), 'utf8');
  const mod = new vm.SourceTextModule(source, { context });
  await mod.link(async (name) => {
    const exports = name === 'vue' ? vue : { resetDiagramCache() { diagramResets++; } };
    return new vm.SyntheticModule(Object.keys(exports), function () {
      for (const [k, v] of Object.entries(exports)) this.setExport(k, v);
    }, { context });
  });
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  await scope.run(() => mod.evaluate());
  return { ...mod.namespace, values, root, storage, link, get diagramResets() { return diagramResets; } };
}

async function tool(t, UI, props, file = 'ToolCard.vue') {
  const source = await fs.readFile(new URL('../web/src/components/' + file, import.meta.url), 'utf8');
  const code = compileScript(parse(source).descriptor, { id: 'test-tool' }).content;
  const context = vm.createContext({ console });
  const mod = new vm.SourceTextModule(code, { context });
  const imports = {
    vue,
    '../store.js': { S: { cwd: '/repo', info: { sep: '/' } }, openFile() {} },
    '../settings.js': { UI },
    '../block-display.js': { useBlockDisplay },
    '../lazy-media.js': { vLazySrc: {} },
    './Icon.vue': { default: {} },
    '../util.js': {
      toolSummary: (args) => args.command || '', toolPath: () => '',
      textOf: (blocks) => (blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n'),
      imagesOf: (blocks) => (blocks || []).filter((b) => b.type === 'image'),
      imageSrc: (im) => `data:${im.mimeType};base64,${im.data}`,
      stripAnsi: (text) => text, isAbsPath: () => false, joinPath: (...parts) => parts.join('/'),
    },
  };
  await mod.link(async (name) => {
    const exports = imports[name];
    assert.ok(exports, name);
    return new vm.SyntheticModule(Object.keys(exports), function () {
      for (const [k, v] of Object.entries(exports)) this.setExport(k, v);
    }, { context });
  });
  await mod.evaluate();
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  return scope.run(() => mod.namespace.default.setup(props, { expose() {} }));
}

test('single monochrome Codex style supports light/dark/auto only and drops accent/style/mdStyle', async (t) => {
  const s = await settings(t, { __v: 24, uiStyle: 'pi', accent: '#7459b4', mdStyle: 'pi', radius: 6, toolsDisplay: 'expanded' });
  assert.equal('uiStyle' in s.UI, false);
  assert.equal('accent' in s.UI, false);
  assert.equal('mdStyle' in s.UI, false);
  assert.equal(s.UI.radius, 10, 'legacy preset radius 6 upgrades to Codex default 10');
  assert.equal(s.UI.toolsDisplay, 'expanded');
  assert.equal(s.root.dataset.theme, 'light');
  s.UI.theme = 'dark';
  await vue.nextTick();
  assert.equal(s.root.dataset.theme, 'dark');
});

test('white rounded π favicon stays unchanged across themes and corner radii', async (t) => {
  const html = await fs.readFile(new URL('../web/index.html', import.meta.url), 'utf8');
  const icon = html.match(/<link rel="icon"[^>]*href="([^"]+)"/)[1];
  assert.equal(icon, '/pi.svg');
  const svg = await fs.readFile(new URL(`../web/public${icon}`, import.meta.url), 'utf8');
  assert.match(svg, /<rect [^>]*rx="8" fill="#ffffff"\/>\s*<path fill="#171717"/);
  const s = await settings(t, {}, { href: icon });
  assert.equal(s.link.href, icon);
  for (const theme of ['dark', 'light', 'auto']) {
    s.UI.theme = theme;
    await vue.nextTick();
    assert.equal(s.link.href, icon);
  }
  for (const radius of [0, 10, 20]) {
    s.UI.radius = radius;
    await vue.nextTick();
    assert.equal(s.values.get('--r'), radius + 'px');
    assert.equal(s.link.href, icon);
  }
});

test('removed legacy fields migrate cleanly when restored from old backups', async (t) => {
  const s = await settings(t, { __v: 15, uiStyle: 'wechat', hoverBox: true, thinkingOpen: true, toolsOpen: false, fontSize: 16 });
  assert.equal(s.UI.thinkingDisplay, 'expanded');
  assert.equal(s.UI.toolsDisplay, 'collapsed');
  assert.equal(s.UI.fontSize, 16);
  for (const key of ['hoverBox', 'thinkingOpen', 'toolsOpen', 'uiStyle', 'accent', 'mdStyle']) assert.equal(key in s.UI, false);
  s.resetSettings();
  assert.equal(s.UI.fontSize, 14);
  assert.equal(s.UI.radius, 10);
});

test('font stacks keep named fonts before generic families, deduplicate and preserve quoted commas', async (t) => {
  const s = await settings(t);
  for (const [presets, mono] of [[s.FONT_PRESETS, false], [s.MONO_PRESETS, true]]) {
    for (const preset of presets) {
      const stack = s.buildFontStack(preset.value, mono);
      const firstGeneric = stack.search(/(?:^|, )(?:system-ui|sans-serif|ui-monospace|monospace)(?:,|$)/);
      const namedTail = mono ? "'Noto Sans Mono CJK SC'" : "'霞鹜文楷 屏幕阅读版'";
      assert.ok(firstGeneric > stack.indexOf(namedTail), preset.label + ': generic families must follow named fallbacks');
    }
  }
  const stack = s.buildFontStack("sans-serif, 'Segoe UI', Segoe UI, 'Example, Text', system-ui");
  assert.ok(stack.startsWith("'Segoe UI', 'Example, Text', 'PingFang SC'"));
  assert.equal(stack.split('Segoe UI').length, 2);
  assert.ok(stack.indexOf('sans-serif') > stack.indexOf('Noto Sans CJK SC'));
  assert.ok(s.buildFontStack("'serif', serif").includes("'serif'"));
  assert.ok(s.buildFontStack('', true).startsWith("'Consolas'"));
});

test('old typography migrates without losing custom fonts or changing the chat text size', async (t) => {
  const oldGitHub = "'PingFang SC', -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif";
  const s = await settings(t, { __v: 15, font: oldGitHub, fontSize: 18, codeFont: "'My Mono'" });
  assert.equal(s.UI.font, s.GITHUB_FONT);
  assert.equal(s.UI.chatFont, '');
  assert.equal(s.UI.chatFontSize, 18);
  assert.equal(s.UI.codeFont, "'My Mono'");
  const custom = await settings(t, { __v: 15, font: "'My Body'", fontSize: 16 });
  assert.equal(custom.UI.font, "'My Body'");
  assert.equal(custom.values.get('--font-chat'), custom.values.get('--font'));
  assert.equal(custom.values.get('--fs-chat'), '16px');
});

test('UI, chat and code fonts and sizes are independent; following UI remains reactive and persists', async (t) => {
  const s = await settings(t);
  s.UI.font = "'Segoe UI'";
  s.UI.chatFont = "'LXGW WenKai'";
  s.UI.codeFont = "'JetBrains Mono'";
  s.UI.fontSize = 13;
  s.UI.chatFontSize = 19;
  s.UI.codeFontSize = 15;
  await vue.nextTick();
  assert.ok(s.values.get('--font').startsWith("'Segoe UI'"));
  assert.ok(s.values.get('--font-chat').startsWith("'LXGW WenKai'"));
  assert.ok(s.values.get('--font-code').startsWith("'JetBrains Mono'"));
  assert.equal(s.values.get('--fs'), '13px');
  assert.equal(s.values.get('--fs-chat'), '19px');
  assert.equal(s.values.get('--fs-code'), '15px');
  const resets = s.diagramResets;
  s.UI.font = "'Arial'";
  await vue.nextTick();
  assert.equal(s.diagramResets, resets);
  s.UI.chatFont = '';
  await vue.nextTick();
  assert.equal(s.values.get('--font-chat'), s.values.get('--font'));
  assert.ok(s.diagramResets > resets);
  const saved = JSON.parse(s.storage.get('seed-pi-web-settings'));
  assert.equal(saved.chatFont, s.UI.chatFont);
  assert.equal(saved.__v, s.VER);
  s.resetSettings();
  await vue.nextTick();
  assert.equal(s.UI.chatFont, '');
  assert.equal(s.UI.chatFontSize, 14);
});

test('font selectors support independent custom values, following UI, and preset resets', async (t) => {
  const s = await settings(t);
  const source = await fs.readFile(new URL('../web/src/components/Settings.vue', import.meta.url), 'utf8');
  const code = compileScript(parse(source).descriptor, { id: 'test-font-settings' }).content;
  const context = vm.createContext({});
  const mod = new vm.SourceTextModule(code, { context });
  const imports = {
    vue,
    '../settings.js': s,
    '../store.js': { toast() {}, readBackup: async () => ({}), restoreBackup: async () => ({}) },
    '../block-display.js': { DISPLAY_MODES },
    '../prefs.js': { flushPrefs: async () => {}, freezePrefs() {} },
    './Icon.vue': { default: {} },
  };
  await mod.link((name) => {
    const exports = imports[name];
    assert.ok(exports, name);
    return new vm.SyntheticModule(Object.keys(exports), function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
    }, { context });
  });
  await mod.evaluate();
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  const panel = scope.run(() => mod.namespace.default.setup({}, { expose() {} }));
  const chat = panel.fontFields.find((field) => field.key === 'chatFont');
  const codeField = panel.fontFields.find((field) => field.key === 'codeFont');
  assert.equal(panel.fontCustom.value.chatFont, false);
  panel.onFontPick({ target: { value: '__custom' } }, chat);
  assert.equal(panel.fontCustom.value.chatFont, true);
  s.UI.chatFont = "'My Chat Font'";
  await vue.nextTick();
  assert.equal(panel.fontCustom.value.chatFont, true);
  panel.onFontPick({ target: { value: "'Fira Code'" } }, codeField);
  await vue.nextTick();
  assert.equal(s.UI.chatFont, "'My Chat Font'");
  assert.equal(s.UI.codeFont, "'Fira Code'");
  assert.equal(panel.fontCustom.value.codeFont, false);
  panel.onFontPick({ target: { value: '' } }, chat);
  await vue.nextTick();
  assert.equal(s.UI.chatFont, '');
  assert.equal(panel.fontCustom.value.chatFont, false);
  assert.equal(panel.textSliders.find(([key]) => key === 'userFontSize')[1], '用户消息字号');
  assert.equal(panel.textSliders.find(([key]) => key === 'chatFontSize')[1], '助手回复字号');
  for (const [key, label] of [['toolFontSize', '工具调用字号'], ['thinkingFontSize', '思考字号']]) {
    const slider = panel.textSliders.find(([field]) => field === key);
    assert.equal(slider[1], label);
    assert.equal(slider[2], 10);
    assert.equal(slider[3], 24);
    assert.equal(slider[5](18), '18px');
  }
});

test('chat text, code blocks, and user bubbles follow Codex monochrome GitHub typography', async () => {
  const read = (path) => fs.readFile(new URL('../web/src/' + path, import.meta.url), 'utf8');
  const [base, github, composer, message, editor, panel, util] = await Promise.all([
    read('style.css'), read('github.css'), read('components/Composer.vue'),
    read('components/MessageItem.vue'), read('components/UserMessageEditor.vue'),
    read('components/Settings.vue'), read('util.js'),
  ]);
  assert.match(base, /\.md \{ font-family: var\(--font-chat\); font-size: var\(--fs-chat\)/);
  assert.match(base, /--bubble-me: #f4f4f4/);
  assert.match(base, /--bubble-me: #303030/);
  assert.match(github, /\.md pre\.code code \{[^}]*font-family: var\(--font-code\);/);
  assert.match(composer, /\.ta \{ font-family: var\(--font-chat\); font-size: var\(--fs-user\)/);
  assert.match(message, /\.me-bubble \{[^}]*font-size: var\(--fs-user\)/);
  assert.match(message, /\.pre \{ font-family: var\(--font-chat\)/);
  assert.match(editor, /textarea \{[^}]*font-family: var\(--font-chat\); font-size: var\(--fs-user\)/);
  assert.match(util, /const font = cs\.getPropertyValue\('--font-chat'\)/);
  assert.match(util, /const mono = cs\.getPropertyValue\('--font-code'\)/);
  assert.doesNotMatch(parse(panel).descriptor.template.content.replace(/<!--[\s\S]*?-->/g, ''), /主题色|整体风格|正文排版/);
});

test('user and assistant message sizes are independent, persist, and reset cleanly', async (t) => {
  const s = await settings(t, { __v: 18, userFontSize: 18, chatFontSize: 22 });
  assert.equal(s.values.get('--fs-user'), '18px');
  assert.equal(s.values.get('--fs-chat'), '22px');
  const resets = s.diagramResets;
  s.UI.userFontSize = 20;
  await vue.nextTick();
  assert.equal(s.values.get('--fs-user'), '20px');
  assert.equal(s.values.get('--fs-chat'), '22px');
  assert.equal(s.diagramResets, resets);
  s.UI.chatFontSize = 24;
  await vue.nextTick();
  assert.equal(s.values.get('--fs-chat'), '24px');
  assert.ok(s.diagramResets > resets);
  s.resetSettings();
  await vue.nextTick();
  assert.equal(s.UI.userFontSize, 14);
  assert.equal(s.UI.chatFontSize, 14);
});

test('old chat size initializes equal user and assistant sizes without the former minus-one offset', async (t) => {
  for (const uiStyle of ['modern', 'github', 'pi']) {
    const s = await settings(t, { __v: 17, uiStyle, chatFontSize: 18 });
    assert.equal(s.UI.userFontSize, 18);
    assert.equal(s.UI.chatFontSize, 18);
  }
  const partial = await settings(t, { __v: 17, fontSize: 20 });
  assert.equal(partial.UI.userFontSize, 14);
  assert.equal(partial.UI.chatFontSize, 14);
  const ancient = await settings(t, { __v: 15, fontSize: 18 });
  assert.equal(ancient.UI.userFontSize, 18);
  assert.equal(ancient.UI.chatFontSize, 18);
  const custom = await settings(t, { __v: 17, userFontSize: 21, chatFontSize: 16 });
  assert.equal(custom.UI.userFontSize, 21);
  assert.equal(custom.UI.chatFontSize, 16);
});

test('tool and thinking sizes are independent, persist, and reset', async (t) => {
  const s = await settings(t, { __v: 17, toolFontSize: 17, thinkingFontSize: 19 });
  assert.equal(s.values.get('--fs-tool'), '17px');
  assert.equal(s.values.get('--fs-thinking'), '19px');
  s.UI.toolFontSize = 21;
  s.UI.thinkingFontSize = 15;
  await vue.nextTick();
  assert.equal(s.values.get('--fs-tool'), '21px');
  assert.equal(s.values.get('--fs-thinking'), '15px');
  s.resetSettings();
  await vue.nextTick();
  assert.equal(s.UI.toolFontSize, 12);
  assert.equal(s.UI.thinkingFontSize, 12);
});

test('old block typography migrates from its actual UI size without losing explicit sizes', async (t) => {
  for (const [uiStyle, fontSize, expected] of [['github', 18, 16], ['modern', 16, 14], ['pi', 18, 18], ['pi', 12, 12]]) {
    const s = await settings(t, { __v: 16, uiStyle, fontSize });
    assert.equal(s.UI.toolFontSize, expected);
    assert.equal(s.UI.thinkingFontSize, expected);
  }
  const defaults = await settings(t, { __v: 16 });
  assert.equal(defaults.UI.toolFontSize, 12);
  const custom = await settings(t, { __v: 16, fontSize: 18, toolFontSize: 20, thinkingFontSize: 15 });
  assert.equal(custom.UI.toolFontSize, 20);
  assert.equal(custom.UI.thinkingFontSize, 15);
});

test('block headings, summaries, previews, diffs and output inherit their own size', async () => {
  const read = (path) => fs.readFile(new URL('../web/src/' + path, import.meta.url), 'utf8');
  const [base, panel] = await Promise.all([read('style.css'), read('components/Settings.vue')]);
  assert.match(base, /\.blk \{ --fs-block: var\(--fs-sm\); font-size: var\(--fs-block\)/);
  assert.match(base, /\.tool-execution \{ --fs-block: var\(--fs-tool\); \}/);
  assert.match(base, /\.thinking-block \{ --fs-block: var\(--fs-thinking\); \}/);
  for (const selector of ['blk-chip', 'blk-sum', 'blk-body']) {
    const rule = base.match(new RegExp('\\.' + selector + ' \\{([^}]+)\\}'))[1];
    assert.match(rule, /font-size: inherit/);
  }
  assert.match(panel, /:aria-label="l"/);
  assert.match(panel, /class="preview process-samples"/);
  assert.match(panel, /工具调用预览 Tool output/);
  assert.match(panel, /思考预览 Thinking/);
});

test('two disclosure modes are independent, reactive and local overrides never change defaults', async () => {
  assert.deepEqual(DISPLAY_MODES.map((m) => m.value), ['collapsed', 'expanded']);
  assert.deepEqual(DISPLAY_MODES.map((m) => m.label), ['折叠', '展开']);
  const UI = vue.reactive({ tool: 'collapsed', thinking: 'collapsed' });
  const scope = vue.effectScope();
  try {
    const a = scope.run(() => useBlockDisplay(() => UI.tool));
    const b = scope.run(() => useBlockDisplay(() => UI.thinking));
    a.expand();
    assert.equal(a.mode.value, 'expanded');
    assert.equal(UI.tool, 'collapsed');
    assert.equal(b.mode.value, 'collapsed');
    a.toggle();
    assert.equal(a.mode.value, 'collapsed');
    a.toggle();
    assert.equal(a.mode.value, 'expanded');
    UI.tool = 'expanded';
    await vue.nextTick();
    assert.equal(a.local.value, null);
    assert.equal(a.mode.value, 'expanded');
    assert.equal(b.mode.value, 'collapsed');
  } finally { scope.stop(); }
});

test('old half-expanded preferences migrate to collapsed, while expanded preferences are retained', async (t) => {
  const s = await settings(t, { __v: 14, thinkingDisplay: 'preview', toolsDisplay: 'expanded' });
  assert.equal(s.UI.thinkingDisplay, 'collapsed');
  assert.equal(s.UI.toolsDisplay, 'expanded');
  const defaults = await settings(t);
  assert.equal(defaults.UI.thinkingDisplay, 'collapsed');
  assert.equal(defaults.UI.toolsDisplay, 'collapsed');
});

test('completed thinking keeps a compact summary and expands the complete text without changing its default', async (t) => {
  const UI = vue.reactive({ thinkingDisplay: 'collapsed' });
  const text = 'First thought.\n\n  Second thought.\t' + 'More thoughts. '.repeat(50);
  const props = vue.reactive({ block: { thinking: text }, streaming: false });
  const s = await tool(t, UI, props, 'ThinkingBlock.vue');
  assert.equal(s.open.value, false);
  assert.equal(s.preview.value.length, 200);
  assert.equal(s.preview.value.startsWith('First thought. Second thought.'), true);
  assert.doesNotMatch(s.preview.value, /[\n\t]/);
  s.toggle();
  assert.equal(s.open.value, true);
  assert.equal(s.text.value, text.trim());
  assert.equal(UI.thinkingDisplay, 'collapsed');
  s.toggle();
  props.streaming = true;
  props.block.thinking += '\nNew streamed thought';
  await vue.nextTick();
  assert.equal(s.open.value, false);
});

test('collapsed thinking follows the latest six lines, font changes and remounts without opening itself', async (t) => {
  const UI = vue.reactive({ thinkingDisplay: 'collapsed', thinkingFontSize: 12, lineHeight: 1.5 });
  const props = vue.reactive({ block: { thinking: Array.from({ length: 30 }, (_, i) => `thought ${i + 1}`).join('\n') }, streaming: true });
  const s = await tool(t, UI, props, 'ThinkingBlock.vue');
  assert.equal(s.livePreview.value.split('\n').length, 6);
  assert.ok(s.livePreview.value.startsWith('thought 25\n'));
  assert.ok(s.livePreview.value.endsWith('thought 30'));
  const viewport = { scrollTop: 0, scrollHeight: 480 };
  s.tailEl.value = viewport;
  await vue.nextTick();
  assert.equal(viewport.scrollTop, 480);
  viewport.scrollHeight = 600;
  props.block.thinking += '\nthought 31';
  await vue.nextTick();
  assert.equal(viewport.scrollTop, 600);
  assert.equal(s.open.value, false);
});

test('tools keep the live tail while collapsed, hide completed output and expand the full scrollable result', async (t) => {
  const UI = vue.reactive({ toolsDisplay: 'collapsed' });
  const text = Array.from({ length: 450 }, (_, i) => `line ${i + 1}`).join('\n');
  const props = vue.reactive({ call: { name: 'powershell', arguments: { command: 'test' } }, exec: { status: 'running', partial: { content: [{ type: 'text', text }] } }, streaming: true });
  const s = await tool(t, UI, props);
  assert.equal(s.preview.value.startsWith('line 445\n'), true);
  assert.equal(s.open.value, false);
  s.toggle();
  assert.equal(s.open.value, true);
  s.toggle();
  assert.equal(s.open.value, false);
  props.exec.status = 'success';
  await vue.nextTick();
  assert.equal(s.preview.value, '');
  s.toggle();
  assert.equal(s.resultText.value.split('\n').length, 450);
});

test('errors surface once, but never override a deliberate manual collapse', async (t) => {
  const UI = vue.reactive({ toolsDisplay: 'collapsed' });
  const props = vue.reactive({ call: { name: 'read', arguments: {} }, exec: { status: 'error', result: { content: [{ type: 'text', text: 'failed' }] } } });
  const s = await tool(t, UI, props);
  assert.equal(s.open.value, true);
  s.toggle();
  props.exec.status = 'running';
  await vue.nextTick();
  props.exec.status = 'error';
  await vue.nextTick();
  assert.equal(s.open.value, false);
  assert.equal(s.statusLabel.value, '失败');
});

test('expanded blocks stay scrollable without half-expanded controls', async () => {
  const read = (path) => fs.readFile(new URL('../web/src/' + path, import.meta.url), 'utf8');
  const [base, toolCard, thinking, settingsPanel] = await Promise.all([
    read('style.css'), read('components/ToolCard.vue'), read('components/ThinkingBlock.vue'), read('components/Settings.vue'),
  ]);
  assert.match(toolCard, /\.body \{ max-height: min\(440px, 50vh\); overflow: auto/);
  assert.match(base, /\.thinking-block \.blk-body \{ max-height: min\(380px, 50vh\); overflow: auto/);
  assert.match(thinking, /v-if="!open && !streaming && preview" class="ellipsis grow blk-sum think-prev"/);
  assert.match(thinking, /v-if="!open && livePreview" ref="tailEl" class="blk-body prose thinking-tail"/);
  assert.match(base, /\.thinking-block \.blk-body\.thinking-tail \{ max-height: 6lh; overflow: hidden/);
  assert.doesNotMatch(base + toolCard + thinking + settingsPanel, /block-expand|block-preview|半折叠|收起为预览|展开全部/);
});
