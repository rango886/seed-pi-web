import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPrefs } from '../server/prefs.js';

test('prefs patch only touched keys, never store the token, and can be replaced wholesale', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'seed-prefs-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'state', 'prefs.json');
  const prefs = createPrefs(file);
  assert.deepEqual(await prefs.read(), {});
  await Promise.all([
    prefs.patch({ set: { 'seed-pi-web-a': '1', 'seed-pi-web-token': 'secret', 'seed-pi-web-ui-storage': 'browser', other: 'x', 'seed-pi-web-n': 2 } }),
    prefs.patch({ set: { 'seed-pi-web-b': '2' } }),
  ]);
  await prefs.patch({ set: { 'seed-pi-web-c': '3' }, remove: ['seed-pi-web-a'] });
  assert.deepEqual(await createPrefs(file).read(), { 'seed-pi-web-b': '2', 'seed-pi-web-c': '3' });
  await prefs.replace({ 'seed-pi-web-z': 'z' });
  assert.deepEqual(await createPrefs(file).read(), { 'seed-pi-web-z': 'z' });
  assert.throws(() => prefs.replace([]));
});

test('web prefs keeps settings/data on server and routes UI state by browser storage mode', async () => {
  const realMap = new Map();
  const realStorage = {
    getItem: (k) => (realMap.has(String(k)) ? realMap.get(String(k)) : null),
    setItem: (k, v) => realMap.set(String(k), String(v)),
    removeItem: (k) => realMap.delete(String(k)),
    key: (i) => [...realMap.keys()][i] ?? null,
    get length() {
      return realMap.size;
    },
  };
  const posted = [];
  const origWindow = globalThis.window;
  const origDoc = globalThis.document;
  const origFetch = globalThis.fetch;
  const origAddEventListener = globalThis.addEventListener;
  const origLocation = globalThis.location;
  try {
    globalThis.window = { localStorage: realStorage };
    globalThis.location = { search: '' };
    globalThis.document = { addEventListener() {}, visibilityState: 'visible' };
    globalThis.addEventListener = () => {};
    globalThis.fetch = async (url, init = {}) => {
      if (!init.method || init.method === 'GET') {
        return {
          ok: true,
          json: async () => ({
            'seed-pi-web-settings': '{"theme":"dark"}',
            'seed-pi-web-history': '["hi"]',
            'seed-pi-web-side': '0',
            'seed-pi-web-side-w': '320',
          }),
        };
      }
      posted.push(JSON.parse(init.body));
      return { ok: true };
    };

    const prefsMod = await import('../web/src/prefs.js');
    await prefsMod.installPrefs();
    const ls = globalThis.window.localStorage;

    assert.equal(prefsMod.getUiStorageMode(), 'server');
    assert.equal(ls.getItem('seed-pi-web-side'), '0');
    assert.equal(ls.getItem('seed-pi-web-settings'), '{"theme":"dark"}');

    // Switch to browser mode: UI state keys are copied into real localStorage once.
    prefsMod.setUiStorageMode('browser');
    assert.equal(realMap.get('seed-pi-web-ui-storage'), 'browser');
    assert.equal(realMap.get('seed-pi-web-side'), '0');
    assert.equal(realMap.get('seed-pi-web-side-w'), '320');
    assert.equal(realMap.has('seed-pi-web-settings'), false);
    assert.equal(realMap.has('seed-pi-web-history'), false);

    // UI state writes go to real localStorage only; settings/history still sync to server.
    ls.setItem('seed-pi-web-side', '1');
    ls.setItem('seed-pi-web-settings', '{"theme":"light"}');
    ls.setItem('seed-pi-web-history', '["hi","yo"]');
    await prefsMod.flushPrefs();

    assert.equal(realMap.get('seed-pi-web-side'), '1');
    assert.deepEqual(posted, [
      {
        set: {
          'seed-pi-web-settings': '{"theme":"light"}',
          'seed-pi-web-history': '["hi","yo"]',
        },
        remove: [],
      },
    ]);

    // Switching back to server reads server copy again without overwriting server keys.
    prefsMod.setUiStorageMode('server');
    assert.equal(realMap.get('seed-pi-web-ui-storage'), 'server');
    assert.equal(ls.getItem('seed-pi-web-side'), '0');
  } finally {
    globalThis.window = origWindow;
    globalThis.document = origDoc;
    globalThis.fetch = origFetch;
    globalThis.addEventListener = origAddEventListener;
    globalThis.location = origLocation;
  }
});
