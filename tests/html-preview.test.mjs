import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import express from 'express';
import { previewService } from '../server/html-preview.js';
import { openPreviewTab, previewDocument, PREVIEW_SANDBOX } from '../web/src/html-document.js';

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'seed-preview-'));
  const dir = path.join(base, '演示');
  await fs.mkdir(path.join(dir, 'styles'), { recursive: true });
  const source = `<!DOCTYPE html><html lang="zh"><head><link rel="stylesheet" href="./styles/main.css"></head>
    <body><img src="a%20b.png"><video poster="a b.png"><source src="demo.mp4"></video><script src="main.js"></script></body></html>`;
  for (const [name, data] of Object.entries({ 'index.html': source, 'a b.png': 'image', 'demo.mp4': '12345678',
    'styles/main.css': `body{background:url('../bg.svg')}`, 'bg.svg': '<svg/>', 'main.js': 'alert(1)',
    '.env': 'hidden', '.key.js': 'hidden', 'unused.js': 'hidden', 'secret.json': 'hidden', 'private.txt': 'hidden' })) {
    await fs.writeFile(path.join(dir, name), data);
  }
  const service = previewService();
  const app = express();
  app.get('/api/preview-assets/:id/*parts', service.asset);
  app.use(express.json());
  service.register(app, (fn) => (req, res) => fn(req, res).catch((e) => res.status(400).json({ error: e.message })));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await fs.rm(base, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = (body, suffix = '') => fetch(`${origin}/api/preview${suffix}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const response = await post({ base, src: './演示/index.html' });
  const entry = await response.json();
  assert.equal(entry.source, source);
  const asset = (rel, headers) => fetch(`${origin}/api/preview-assets/${entry.id}/${rel}`, { headers });
  const save = (format, html = source) => post({ id: entry.id, source: html, format }, '/export');
  return { base, dir, asset, post, save, source };
}

test('preview URLs support file-relative media, CORS and ranges but not arbitrary file reads', async (t) => {
  const { asset, post, base, dir } = await fixture(t);
  const image = await asset('a%20b.png', { Origin: 'null' });
  assert.equal(await image.text(), 'image');
  assert.equal(image.headers.get('access-control-allow-origin'), '*');
  assert.match(image.headers.get('content-security-policy'), /sandbox/);
  const range = await asset('demo.mp4', { Range: 'bytes=2-4' });
  assert.equal(range.status, 206);
  assert.equal(await range.text(), '345');
  assert.equal((await asset('main.js')).status, 200);
  for (const rel of ['.env', '.key.js', 'unused.js', 'secret.json', 'private.txt', 'index.html', '..%2fmain.js', '..%5cmain.js', 'main.js%3Afoo.js']) {
    assert.equal((await asset(rel)).status, 404, rel);
  }
  for (const src of ['../index.html', '/etc/file.html', 'C:\\dir\\test.html', '演示/main.js', 'https://example.invalid/file.html']) {
    assert.equal((await post({ base, src })).status, 400, src);
  }
  await fs.symlink(base, path.join(dir, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await asset('link/演示/main.js')).status, 404);
  assert.equal((await post({ base, src: '演示/link/演示/index.html' })).status, 400);
});

test('single HTML inlines CSS dependencies, media and JS; ZIP contains only referenced files', async (t) => {
  const { save } = await fixture(t);
  const single = await (await save('single')).text();
  assert.match(single, /data:image\/png;base64,aW1hZ2U=/);
  assert.match(single, /data:video\/mp4;base64/);
  assert.match(single, /data:text\/javascript;base64/);
  assert.match(single, /lang="zh"/);
  const css = single.match(/data:text\/css;base64,([\w+/=]+)/)[1];
  assert.match(Buffer.from(css, 'base64').toString(), /data:image\/svg\+xml;base64/);
  assert.doesNotMatch(single, /preview-assets|token=/);
  const zip = Buffer.from(await (await save('zip')).arrayBuffer());
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  for (const name of ['index.html', 'a b.png', 'styles/main.css', 'main.js', 'bg.svg', 'demo.mp4']) assert.ok(zip.includes(name), name);
  for (const name of ['.env', 'secret.json', 'private.txt']) assert.equal(zip.includes(name), false);
  for (const src of ['../x.png', 'missing.png', 'https://example.invalid/im.png', '.env']) {
    assert.equal((await save('single', `<img src="${src}">`)).status, 400);
  }
});

test('only inline demos opt into low-priority control styles, never file or source previews', () => {
  const page = '<style>button{border:0}</style><button>Test</button>';
  assert.doesNotMatch(previewDocument(page, ''), /@layer seed-demo/);
  const demo = previewDocument(page, '', true, true);
  assert.match(demo, /color-scheme:dark/);
  assert.match(demo, /@layer seed-demo/);
  assert.ok(demo.endsWith(page));
});

test('embedded and new-tab previews allow pointer lock but not same-origin access', (t) => {
  assert.deepEqual(PREVIEW_SANDBOX.split(' ').sort(), ['allow-pointer-lock', 'allow-scripts']);
  const frame = { style: {}, setAttribute(name, value) { this[name] = value; } };
  const tab = { document: { createElement: () => frame, body: { appendChild() {} } } };
  globalThis.window = { open: () => tab };
  t.after(() => { delete globalThis.window; });
  openPreviewTab('<canvas></canvas>', 'Game');
  assert.equal(frame.sandbox, PREVIEW_SANDBOX);
});

test('inline and file previews allow HTTPS resources and network requests without relaxing the sandbox', () => {
  const base = 'http://127.0.0.1:8787/api/preview-assets/123/';
  for (const [assets, inline] of [[base, false], [base, true], ['', true]]) {
    const html = previewDocument('', assets, false, inline);
    const policy = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
    const rules = new Map(policy.split('; ').map((rule) => {
      const [name, ...sources] = rule.split(' ');
      return [name, sources];
    }));
    for (const type of ['script', 'style', 'font', 'img', 'media']) {
      const sources = rules.get(`${type}-src`);
      assert.ok(sources.includes('https:'), type);
      if (assets) assert.ok(sources.includes(assets), type);
      assert.ok(!sources.includes('http:'), type);
    }
    assert.deepEqual(rules.get('connect-src'), ['http:', 'https:', 'ws:', 'wss:']);
    assert.deepEqual(rules.get('base-uri'), [assets || "'none'"]);
    for (const name of ['default-src', 'object-src', 'form-action', 'frame-src', 'worker-src']) {
      assert.deepEqual(rules.get(name), ["'none'"]);
    }
  }
});

test('sandbox installs policy and base before any page content without rewriting original paths', () => {
  const base = 'https://test.local/api/preview-assets/123/';
  const html = previewDocument('<script>run()</script><img src="./pic.png">', base);
  assert.ok(html.indexOf('Content-Security-Policy') < html.indexOf('run()'));
  assert.ok(html.includes(`<base href="${base}">`));
  assert.ok(html.includes(`base-uri ${base}`));
  assert.match(html, /default-src 'none'/);
  assert.match(html, /<img src="\.\/pic.png">/);
  assert.doesNotMatch(html, /allow-same-origin|token=|unsafe-eval/);
});
