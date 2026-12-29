import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import * as vue from 'vue';
import { parse, compileScript } from 'vue/compiler-sfc';
import { readSessionSnapshot } from '../server/sessions.js';
import { externalizeBlobs, readBlob, resolveBlobImages, MIN_SIZE } from '../server/blobs.js';

function makeBase64(byteLen, seed = 65) {
  const buf = Buffer.alloc(byteLen);
  for (let i = 0; i < byteLen; i++) buf[i] = (seed + i * 31) & 0xff;
  return { buf, b64: buf.toString('base64') };
}

test('large session snapshot streams JSONL, offloads user/tool images to file blobs, preserves non-image text, and caches', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'seed-large-snap-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'huge.jsonl');

  const userImg = makeBase64(300 * 1024, 17); // ~400KB base64
  const toolImg = makeBase64(400 * 1024, 99); // ~533KB base64
  const smallImg = makeBase64(128, 7); // < MIN_SIZE, stays inline
  const fakeJsonText = `Here is literal JSON: {"type":"image","data":"${'A'.repeat(MIN_SIZE + 100)}","mimeType":"image/png"}`;

  const lines = [];
  lines.push(JSON.stringify({ type: 'session', id: 'sess-large', cwd: dir, timestamp: '2026-01-01T00:00:00.000Z' }));
  let prev = null;
  const push = (obj) => {
    obj.parentId = prev;
    prev = obj.id;
    lines.push(JSON.stringify(obj));
  };

  // 100 turns + 20 huge user/tool images (crosses multiple 4MB read chunks!)
  for (let i = 0; i < 100; i++) {
    const uContent = [{ type: 'text', text: i === 0 ? fakeJsonText : `第 ${i + 1} 轮问题` }];
    if (i < 10) uContent.push({ type: 'image', data: userImg.b64, mimeType: 'image/png' });
    if (i === 10) uContent.push({ type: 'image', data: smallImg.b64, mimeType: 'image/gif' });
    push({
      type: 'message',
      id: `u${i}`,
      timestamp: `2026-01-01T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`,
      message: { role: 'user', content: uContent, timestamp: 1700000000000 + i * 2000 },
    });
    if (i < 10) {
      push({
        type: 'message',
        id: `t${i}`,
        timestamp: `2026-01-01T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.500Z`,
        message: {
          role: 'toolResult',
          toolCallId: `tc${i}`,
          toolName: 'read',
          content: [
            { type: 'text', text: 'Read image' },
            { type: 'image', mimeType: 'image/jpeg', data: toolImg.b64 },
          ],
          timestamp: 1700000000500 + i * 2000,
        },
      });
    }
    push({
      type: 'message',
      id: `a${i}`,
      timestamp: `2026-01-01T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.900Z`,
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: `第 ${i + 1} 轮回答\n\n\`\`\`js\nconsole.log(${i});\n\`\`\`` }],
        provider: 'test',
        model: 'm1',
        usage: { input: 100, output: 50, cacheRead: 20, cacheWrite: 0, cost: { total: 0.001 } },
        timestamp: 1700000001000 + i * 2000,
      },
    });
  }
  await fs.writeFile(file, lines.join('\n') + '\n');

  const t0 = performance.now();
  const snap = await readSessionSnapshot(file);
  const coldMs = performance.now() - t0;

  assert.equal(snap.messages.length, 210);
  assert.equal(snap.messages[0].content[0].text, fakeJsonText, 'literal JSON string inside text must not be touched');

  // Big user image externalized to file-backed blob
  const firstUserImg = snap.messages[0].content[1];
  assert.equal(firstUserImg.type, 'image');
  assert.equal(firstUserImg.data, undefined);
  assert.match(firstUserImg.blob, /^f[0-9a-f]{40}$/);
  assert.equal(firstUserImg.mimeType, 'image/png');

  // Big toolResult image externalized to file-backed blob
  const firstToolImg = snap.messages[1].content[1];
  assert.equal(firstToolImg.type, 'image');
  assert.equal(firstToolImg.data, undefined);
  assert.match(firstToolImg.blob, /^f[0-9a-f]{40}$/);
  assert.equal(firstToolImg.mimeType, 'image/jpeg');

  // Small image remains inline
  const smallUserMsg = snap.messages.find((m) => m._entryId === 'u10');
  assert.equal(smallUserMsg.content[1].data, smallImg.b64);
  assert.equal(smallUserMsg.content[1].blob, undefined);

  // Reading file-backed blobs returns exact bytes and mimeType
  const fetchedUser = await readBlob(firstUserImg.blob);
  assert.equal(fetchedUser.mimeType, 'image/png');
  assert.deepEqual(fetchedUser.buffer, userImg.buf);

  const fetchedTool = await readBlob(firstToolImg.blob);
  assert.equal(fetchedTool.mimeType, 'image/jpeg');
  assert.deepEqual(fetchedTool.buffer, toolImg.buf);

  // Resolving blob images back for web_edit / prompt restores exact base64
  const resolved = await resolveBlobImages([firstUserImg]);
  assert.equal(resolved[0].data, userImg.b64);
  assert.equal(resolved[0].mimeType, 'image/png');
  assert.equal(resolved[0].blob, undefined);

  // Second call hits snapshot cache
  const t1 = performance.now();
  const snap2 = await readSessionSnapshot(file);
  const warmMs = performance.now() - t1;
  assert.equal(snap2.messages.length, 210);
  assert.ok(warmMs < Math.max(25, coldMs), `warm cache (${warmMs.toFixed(1)}ms) should be fast (cold ${coldMs.toFixed(1)}ms)`);

  // Mutating snap2.state does not poison cached state
  snap2.state.model = { provider: 'mutated', id: 'x' };
  const snap3 = await readSessionSnapshot(file);
  assert.equal(snap3.state.model.id, 'm1');

  // Appending to the file invalidates snapshot cache
  await fs.appendFile(file, JSON.stringify({
    type: 'message', id: 'u100', parentId: prev, timestamp: '2026-01-01T01:00:00.000Z',
    message: { role: 'user', content: '新的一轮', timestamp: 1700009999000 },
  }) + '\n');
  const snap4 = await readSessionSnapshot(file);
  assert.equal(snap4.messages.length, 211);
});

test('externalizeBlobs offloads big images across user, toolResult, rec and editorImages without touching small ones', async () => {
  const big = makeBase64(24 * 1024, 42);
  const small = makeBase64(64, 3);
  const msg = {
    t: 'reply',
    rid: 1,
    data: {
      messages: [
        { role: 'user', content: [{ type: 'image', mimeType: 'image/png', data: big.b64 }, { type: 'image', mimeType: 'image/png', data: small.b64 }] },
        { role: 'toolResult', content: [{ type: 'image', mimeType: 'image/webp', data: big.b64 }] },
      ],
      data: {
        editorImages: [{ type: 'image', mimeType: 'image/png', data: big.b64 }],
      },
    },
  };
  const out = externalizeBlobs(msg);
  assert.ok(out.data.messages[0].content[0].blob);
  assert.equal(out.data.messages[0].content[0].data, undefined);
  assert.equal(out.data.messages[0].content[1].data, small.b64);
  assert.ok(out.data.messages[1].content[0].blob);
  assert.ok(out.data.data.editorImages[0].blob);

  const restored = await resolveBlobImages(out.data.data.editorImages);
  assert.equal(restored[0].data, big.b64);

  // Already externalized payload returns the exact same object (zero copy / zero re-hash)
  assert.equal(externalizeBlobs(out), out);
});

test('ChatView renders only the tail slice on switch, preserves scroll position when loading older messages, and reveals jump targets', async (t) => {
  const source = await fs.readFile(new URL('../web/src/components/ChatView.vue', import.meta.url), 'utf8');
  const descriptor = parse(source).descriptor;
  const code = compileScript(descriptor, { id: 'test' }).content;
  const mounted = [], unmounted = [], observers = [];
  const noop = () => {};
  const S = vue.reactive({ messages: [], tick: 0, activeTab: 'chat', widgets: {}, queue: { steering: [], followUp: [] }, branchJump: null });
  const context = vm.createContext({
    console,
    window: { addEventListener: noop, removeEventListener: noop },
    CSS: { escape: String },
    requestAnimationFrame: (cb) => (cb(), 1),
    cancelAnimationFrame: noop,
    setTimeout: noop,
    clearTimeout: noop,
    ResizeObserver: class {
      constructor(cb) { this.cb = cb; observers.push(this); }
      observe() {}
      disconnect() {}
    },
  });
  const imports = {
    '../store.js': { S, openDirPicker: noop, restartExited: noop, viewer: false },
    '../settings.js': { UI: {}, view: {}, openLightbox: noop },
    '../util.js': { textOf: String, splitAttachments: (text) => ({ text, attachments: [] }) },
    '../lazy-media.js': { deferChatMedia: noop },
  };
  const mod = new vm.SourceTextModule(code, { context });
  await mod.link(async (name) => {
    const values = name === 'vue'
      ? { ...vue, onMounted: (cb) => mounted.push(cb), onUnmounted: (cb) => unmounted.push(cb) }
      : name.endsWith('.vue') ? { default: {} } : imports[name];
    return new vm.SyntheticModule(Object.keys(values), function () {
      for (const [k, v] of Object.entries(values)) this.setExport(k, v);
    }, { context });
  });
  await mod.evaluate();
  const scope = vue.effectScope();
  const s = scope.run(() => mod.namespace.default.setup({}, { expose: noop, emit: noop }));
  t.after(() => { unmounted.forEach((cb) => cb()); scope.stop(); });

  let top = 0;
  const el = vue.markRaw({
    scrollHeight: 4000, clientHeight: 600, offsetWidth: 1000, clientWidth: 990,
    get scrollTop() { return top; },
    set scrollTop(v) { top = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight)); },
    scrollTo({ top: t2 }) { this.scrollTop = t2; },
    getBoundingClientRect: () => ({ top: 0 }),
    querySelector: () => null,
  });
  s.scroller.value = el;
  s.inner.value = {};
  mounted.forEach((cb) => cb());

  // Switch to a 200-message conversation
  S.messages = Array.from({ length: 200 }, (_, i) => ({ _k: i + 1, _entryId: `e${i}`, role: i % 2 ? 'assistant' : 'user', content: `msg ${i}` }));
  await vue.nextTick();
  await vue.nextTick();
  assert.equal(s.visibleMessages.value.length, 40, 'initially renders only the recent tail');
  assert.equal(s.startIndex.value, 160);
  assert.equal(el.scrollTop, 3400, 'starts scrolled to bottom');

  // Scroll near the top: loads an older batch and anchors scrollTop by the height delta
  el.scrollTop = 200;
  const prevTop = el.scrollTop;
  const loading = s.loadMore();
  el.scrollHeight += 3600; // simulate 40 prepended messages adding 3600px
  await loading;
  assert.equal(s.startIndex.value, 120);
  assert.equal(s.visibleMessages.value.length, 80);
  assert.equal(el.scrollTop, prevTop + 3600, 'scrollTop shifts by exact delta so reading position does not jump');

  // Outline jump reveals an unmounted earlier message on demand
  await s.ensureMessageKey(15);
  assert.equal(s.startIndex.value, 6, 'reveals target message with context above it');

  // Home reveals everything back to message 0
  s.jumpTo(true);
  await vue.nextTick();
  assert.equal(s.startIndex.value, 0);
  assert.equal(el.scrollTop, 0);
});

test('images use text-first lazy loading and async decoding, and setAssetBase preserves cached markdown across directories', async () => {
  const [msgVue, toolVue, utilJs] = await Promise.all([
    fs.readFile(new URL('../web/src/components/MessageItem.vue', import.meta.url), 'utf8'),
    fs.readFile(new URL('../web/src/components/ToolCard.vue', import.meta.url), 'utf8'),
    fs.readFile(new URL('../web/src/util.js', import.meta.url), 'utf8'),
  ]);
  assert.match(msgVue, /v-lazy-src="rawUrl\(a\.path\)"[^>]*class="pic"[^>]*loading="lazy"[^>]*decoding="async"/);
  assert.match(msgVue, /v-lazy-src="imageSrc\(im\)"[^>]*loading="lazy"[^>]*decoding="async"/);
  assert.match(toolVue, /v-lazy-src="imageSrc\(im\)"[^>]*loading="lazy"[^>]*decoding="async"/);
  assert.match(utilJs, /loading="lazy" decoding="async"/);
  assert.match(utilJs, /data-lazy-src/);
  assert.doesNotMatch(utilJs, /function setAssetBase[\s\S]*?mdCache\.clear\(\)/);
});

test('rapid session switching ignores stale responses so the latest selection always wins', async (t) => {
  const noop = () => {};
  const storage = new Map();
  const context = vm.createContext({
    console, URL, URLSearchParams, setTimeout: noop, clearTimeout: noop,
    location: { search: '', href: 'http://localhost/' },
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
    document: { addEventListener: noop, title: '' }, window: {},
  });
  const pending = new Map();
  const api = {
    CID: 'owner', http: { get: async () => [] }, rawUrl: (p) => '/raw/' + p,
    call: (method, args) => new Promise((resolve) => pending.set(args.file, resolve)),
  };
  const synthetic = (values) => new vm.SyntheticModule(Object.keys(values), function () { for (const [k, v] of Object.entries(values)) this.setExport(k, v); }, { context });
  const apiModule = synthetic({ connect: noop, fire: noop, upload: noop, ...api });
  const settings = synthetic({ UI: {}, view: vue.reactive({}) });
  const urlRoute = synthetic(await import('../web/src/url-route.js'));
  const util = new vm.SourceTextModule(await fs.readFile(new URL('../web/src/util.js', import.meta.url), 'utf8'), { context });
  await util.link(async (name) => name === './api.js' ? apiModule : name === './url-route.js' ? urlRoute : name === 'dompurify' ? synthetic({ default: { addHook: noop } }) : synthetic(await import(name === './icons.js' ? '../web/src/icons.js' : name)));
  const store = new vm.SourceTextModule(await fs.readFile(new URL('../web/src/store.js', import.meta.url), 'utf8'), { context });
  await store.link(async (name) => name === './util.js' ? util : name === './api.js' ? apiModule : name === './url-route.js' ? urlRoute : name === './settings.js' ? settings : synthetic(vue));
  await store.evaluate();
  const { S, openSession } = store.namespace;
  const scope = vue.effectScope();
  t.after(() => scope.stop());

  const pA = openSession('/sessions/heavy-A.jsonl');
  const pB = openSession('/sessions/light-B.jsonl');
  // B finishes before A
  pending.get('/sessions/light-B.jsonl')({ lazy: { cwd: '/proj', file: '/sessions/light-B.jsonl', messages: [{ role: 'user', content: 'from B' }], state: {}, models: [] } });
  await pB;
  assert.equal(S.lazy.file, '/sessions/light-B.jsonl');
  assert.equal(S.messages[0].content, 'from B');

  // Heavy A resolves late and must NOT overwrite B
  pending.get('/sessions/heavy-A.jsonl')({ lazy: { cwd: '/proj', file: '/sessions/heavy-A.jsonl', messages: [{ role: 'user', content: 'from A' }], state: {}, models: [] } });
  await pA;
  assert.equal(S.lazy.file, '/sessions/light-B.jsonl');
  assert.equal(S.messages[0].content, 'from B');
  assert.equal(S.switching, false);
});

test('ChatView runs fade-out and fade-in transitions on session switches without delaying scroll positioning', async (t) => {
  const source = await fs.readFile(new URL('../web/src/components/ChatView.vue', import.meta.url), 'utf8');
  const descriptor = parse(source).descriptor;
  const code = compileScript(descriptor, { id: 'test-fade' }).content;
  for (const rule of source.match(/\.inner\.fade-[^{]+\{[^}]*\}/g)) {
    assert.doesNotMatch(rule, /transform|translate|margin|padding/, 'session fades must not move the text or change scroll height');
  }
  const mounted = [], unmounted = [], frames = [], timers = [];
  const noop = () => {};
  let deferred = 0;
  const S = vue.reactive({ messages: [], tick: 0, activeTab: 'chat', switching: false, widgets: {}, queue: { steering: [], followUp: [] }, branchJump: null });
  const context = vm.createContext({
    console,
    window: { addEventListener: noop, removeEventListener: noop },
    CSS: { escape: String },
    requestAnimationFrame: (cb) => (frames.push(cb), frames.length),
    cancelAnimationFrame: noop,
    setTimeout: (cb) => (timers.push(cb), timers.length),
    clearTimeout: noop,
    ResizeObserver: class { observe() {} disconnect() {} },
  });
  const imports = {
    '../store.js': { S, openDirPicker: noop, restartExited: noop, viewer: false },
    '../settings.js': { UI: {}, view: {}, openLightbox: noop },
    '../util.js': { textOf: String, splitAttachments: (text) => ({ text, attachments: [] }) },
    '../lazy-media.js': { deferChatMedia: () => { deferred++; } },
  };
  const mod = new vm.SourceTextModule(code, { context });
  await mod.link(async (name) => {
    const values = name === 'vue'
      ? { ...vue, onMounted: (cb) => mounted.push(cb), onUnmounted: (cb) => unmounted.push(cb) }
      : name.endsWith('.vue') ? { default: {} } : imports[name];
    return new vm.SyntheticModule(Object.keys(values), function () {
      for (const [k, v] of Object.entries(values)) this.setExport(k, v);
    }, { context });
  });
  await mod.evaluate();
  const scope = vue.effectScope();
  const s = scope.run(() => mod.namespace.default.setup({}, { expose: noop, emit: noop }));
  t.after(() => { unmounted.forEach((cb) => cb()); scope.stop(); });
  mounted.forEach((cb) => cb());

  assert.equal(s.fadePhase.value, 'idle');
  S.switching = true;
  await vue.nextTick();
  assert.equal(s.fadePhase.value, 'out', 'content fades out while switching');

  S.messages = [{ _k: 1, role: 'user', content: 'hello' }];
  S.switching = false;
  await vue.nextTick();
  await vue.nextTick();
  assert.equal(deferred, 1, 'defers image loading until after text paint');
  assert.equal(s.fadePhase.value, 'entering', 'starts hidden for fade-in');

  // Double rAF advances entering -> in, then timer resets to idle
  frames.splice(0).forEach((cb) => cb());
  assert.equal(s.fadePhase.value, 'entering');
  frames.splice(0).forEach((cb) => cb());
  assert.equal(s.fadePhase.value, 'in');
  timers.splice(0).forEach((cb) => cb());
  assert.equal(s.fadePhase.value, 'idle');
});

test('lazy-media defers image loading until text paint gate opens and bounds concurrent loads', async () => {
  const frames = [];
  let ioCb = null;
  const allImgs = [];
  function makeImg() {
    const listeners = new Map();
    const classes = new Set();
    const attrs = {};
    const img = {
      nodeType: 1,
      localName: 'img',
      isConnected: true,
      dataset: {},
      complete: false,
      naturalWidth: 0,
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        contains: (x) => classes.has(x),
      },
      setAttribute(k, v) { attrs[k] = v; },
      getAttribute(k) { return attrs[k] ?? null; },
      removeAttribute(k) { delete attrs[k]; },
      hasAttribute(k) { return Object.hasOwnProperty.call(attrs, k); },
      addEventListener(type, fn) { listeners.set(type, fn); },
      removeEventListener(type) { listeners.delete(type); },
      fireLoad() { this.complete = true; this.naturalWidth = 100; listeners.get('load')?.(); },
    };
    allImgs.push(img);
    return img;
  }

  const context = vm.createContext({
    console,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (cb) => (frames.push(cb), frames.length),
    cancelAnimationFrame: () => {},
    document: { querySelectorAll: () => allImgs.filter((i) => i.dataset.lazySrc) },
    IntersectionObserver: class {
      constructor(cb) { ioCb = cb; }
      observe() {}
      unobserve() {}
    },
  });
  const mod = new vm.SourceTextModule(await fs.readFile(new URL('../web/src/lazy-media.js', import.meta.url), 'utf8'), { context });
  await mod.link(() => { throw new Error('unexpected import'); });
  await mod.evaluate();
  const { vLazySrc, deferChatMedia, BLANK_IMG } = mod.namespace;

  // Activate text-first gate
  deferChatMedia();
  const imgs = Array.from({ length: 6 }, () => makeImg());
  imgs.forEach((img, i) => vLazySrc.mounted(img, { value: `/api/fs/raw?path=pic${i}.png` }));

  // Even when intersecting, nothing fetches until text has painted (2 rAFs)
  ioCb(imgs.map((target) => ({ target, isIntersecting: true })));
  assert.ok(imgs.every((img) => img.getAttribute('src') === BLANK_IMG), 'no image starts before text paint gate opens');

  // Open gate via double rAF: max 4 concurrent images start loading
  frames.splice(0).forEach((cb) => cb());
  frames.splice(0).forEach((cb) => cb());
  const started = imgs.filter((img) => img.getAttribute('src') !== BLANK_IMG);
  assert.equal(started.length, 4, 'concurrency capped at 4 simultaneous image loads');
  assert.equal(imgs[4].getAttribute('src'), BLANK_IMG);
  assert.equal(imgs[5].getAttribute('src'), BLANK_IMG);

  // Completing loaded images drains the remaining queue and transitions pending -> reveal -> loaded
  imgs[0].fireLoad();
  imgs[1].fireLoad();
  assert.equal(imgs[0].classList.contains('lazy-pending'), false);
  assert.equal(imgs[0].classList.contains('lazy-reveal'), true);
  frames.splice(0).forEach((cb) => cb());
  frames.splice(0).forEach((cb) => cb());
  assert.equal(imgs[0].classList.contains('lazy-reveal'), false);
  assert.equal(imgs[0].classList.contains('lazy-loaded'), true);
  assert.equal(imgs[4].getAttribute('src'), '/api/fs/raw?path=pic4.png');
  assert.equal(imgs[5].getAttribute('src'), '/api/fs/raw?path=pic5.png');
  // Clean up remaining in-flight timers so the test exits immediately
  imgs.slice(2).forEach((img) => img.fireLoad());
  frames.splice(0).forEach((cb) => cb());
  frames.splice(0).forEach((cb) => cb());
});

test('Markdown images keep intrinsic proportions with square shimmer only until preload reveals them', async () => {
  const [styleCss, msgVue, toolVue] = await Promise.all([
    fs.readFile(new URL('../web/src/style.css', import.meta.url), 'utf8'),
    fs.readFile(new URL('../web/src/components/MessageItem.vue', import.meta.url), 'utf8'),
    fs.readFile(new URL('../web/src/components/ToolCard.vue', import.meta.url), 'utf8'),
  ]);
  const image = styleCss.match(/^\.md img \{([^}]+)\}/m)[1];
  assert.match(image, /max-width: 100%;/);
  assert.match(image, /max-height: var\(--md-img-limit/);
  assert.match(image, /width: auto; height: auto;/);
  assert.match(image, /border-radius: var\(--r-md\)/);
  assert.doesNotMatch(styleCss, /\.chat \.md img \{[^}]*\sheight: (?!auto)/);
  assert.match(styleCss, /\.chat \.md img\.lazy-pending \{[^}]*aspect-ratio: 1;/);
  assert.match(styleCss, /@keyframes lazy-shimmer/);
  assert.match(msgVue, /\.imgs img\.lazy-pending \{ width: 160px; height: 160px; \}/);
  assert.match(toolVue, /\.imgs img\.lazy-pending \{ width: 200px; height: 200px; \}/);

  // Offscreen Image preloading keeps DOM img on BLANK_IMG shimmer until decoded, then swaps and fades in
  const frames = [];
  const loaders = [];
  let ioCb = null;
  const classes = new Set();
  const attrs = {};
  let dispatchedErrors = 0;
  const imgEl = {
    nodeType: 1, localName: 'img', isConnected: true, dataset: {}, complete: false, naturalWidth: 0,
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      contains: (x) => classes.has(x),
    },
    setAttribute(k, v) { attrs[k] = v; },
    getAttribute(k) { return attrs[k] ?? null; },
    removeAttribute(k) { delete attrs[k]; },
    hasAttribute(k) { return Object.hasOwnProperty.call(attrs, k); },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { dispatchedErrors++; },
  };
  const context = vm.createContext({
    console, setTimeout, clearTimeout,
    Event: class { constructor(type) { this.type = type; } },
    Image: class {
      constructor() { loaders.push(this); }
      decode() { return Promise.resolve(); }
    },
    requestAnimationFrame: (cb) => (frames.push(cb), frames.length),
    cancelAnimationFrame: () => {},
    document: { querySelectorAll: () => [imgEl] },
    IntersectionObserver: class { constructor(cb) { ioCb = cb; } observe() {} unobserve() {} },
  });
  const mod = new vm.SourceTextModule(await fs.readFile(new URL('../web/src/lazy-media.js', import.meta.url), 'utf8'), { context });
  await mod.link(() => { throw new Error('unexpected import'); });
  await mod.evaluate();
  const { vLazySrc, BLANK_IMG } = mod.namespace;

  vLazySrc.mounted(imgEl, { value: '/api/fs/raw?path=art.png' });
  ioCb([{ target: imgEl, isIntersecting: true }]);
  assert.equal(loaders.length, 1);
  assert.equal(loaders[0].src, '/api/fs/raw?path=art.png');
  assert.equal(imgEl.getAttribute('src'), BLANK_IMG, 'keeps shimmer placeholder on DOM element while downloading');
  assert.equal(imgEl.classList.contains('lazy-pending'), true);

  loaders[0].onload();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(imgEl.getAttribute('src'), '/api/fs/raw?path=art.png', 'swaps to real URL only after decode');
  assert.equal(imgEl.classList.contains('lazy-pending'), false);
  assert.equal(imgEl.classList.contains('lazy-reveal'), true);
  frames.splice(0).forEach((cb) => cb());
  frames.splice(0).forEach((cb) => cb());
  assert.equal(imgEl.classList.contains('lazy-loaded'), true);
  assert.equal(dispatchedErrors, 0);
});

test('PiAgent.snapshot caches externalized messages across session switches and invalidates on updates', async (t) => {
  const { PiAgent } = await import('../server/pi-agent.js');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'seed-agent-snap-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'sess.jsonl');
  await fs.writeFile(file, '{"type":"session","id":"s1"}\n');

  const agent = new PiAgent({ cwd: dir, sessionFile: file });
  agent.alive = true;
  agent.saved = true;
  let rpcCalls = 0;
  const big = makeBase64(24 * 1024, 11);
  agent.write = (cmd) => {
    rpcCalls++;
    const p = agent.pending.get(cmd.id);
    agent.pending.delete(cmd.id);
    p.resolve({
      type: 'response',
      id: cmd.id,
      success: true,
      data: { messages: [{ role: 'user', content: [{ type: 'image', mimeType: 'image/png', data: big.b64 }] }] },
    });
  };

  const s1 = await agent.snapshot();
  assert.equal(rpcCalls, 1);
  assert.ok(s1.messages[0].content[0].blob, 'large image externalized once');
  await new Promise((r) => setTimeout(r, 20)); // allow async fs.stat to populate snapshotCache

  // Second switch back hits cache without calling get_messages on pi
  const s2 = await agent.snapshot();
  assert.equal(rpcCalls, 1, 'repeat snapshot hits cache with zero IPC');
  assert.equal(s2.messages, s1.messages);

  // Invalidation forces fresh get_messages
  agent.invalidateSnapshotCache();
  await agent.snapshot();
  assert.equal(rpcCalls, 2);
});
