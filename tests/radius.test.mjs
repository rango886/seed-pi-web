import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const read = (path) => fs.readFile(new URL('../web/src/' + path, import.meta.url), 'utf8');

function rule(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp('(?:^|\\n)' + escaped + ' \\{([^}]+)\\}'));
  assert.ok(match, selector);
  return match[1];
}

test('Codex radius hierarchy derives proportionally from global --r and collapses cleanly at zero', async () => {
  const [base, github] = await Promise.all([read('style.css'), read('github.css')]);
  assert.match(base, /--r-xs: calc\(var\(--r\) \* 0\.6\);/);
  assert.match(base, /--r-sm: calc\(var\(--r\) \* 0\.8\);/);
  assert.match(base, /--r-md: var\(--r\);/);
  assert.match(base, /--r-lg: calc\(var\(--r\) \* 1\.4\);/);
  assert.match(base, /--r-xl: calc\(var\(--r\) \* 2\);/);
  assert.match(base, /--r-bubble: calc\(var\(--r\) \* 1\.8\);/);
  assert.match(base, /--r-pill: 9999px;/);
  assert.match(base, /--r-inner: max\(0px, calc\(var\(--r-md\) - 1px\)\)/);
  assert.match(base, /--r-inset: max\(0px, calc\(var\(--r-sm\) - 2px\)\)/);
  assert.doesNotMatch(github, /--r-[\w-]+:/);
});

test('buttons, popups, modals and message bubbles use Codex radius tokens consistently', async () => {
  const [base, composer, chat, picker, lightbox, message, directory] = await Promise.all([
    read('style.css'), read('components/Composer.vue'), read('components/ChatView.vue'),
    read('components/DirPicker.vue'), read('components/Lightbox.vue'),
    read('components/MessageItem.vue'), read('components/DirectoryMenu.vue'),
  ]);
  for (const [css, selectors] of [
    [base, ['.btn', '.input', '.modal', '.pop', '.switch', '.mp-video .mp-big', '.mp-audio .mp-round']],
    [composer, ['.box', '.ibtn', '.chip', '.round', '.att .x']],
    [chat, ['.tobottom']], [picker, ['.favdel']], [lightbox, ['.lb-nav']],
  ]) {
    for (const selector of selectors) assert.match(rule(css, selector), /border-radius: var\(--r(?:-[\w-]+)?\)/);
  }
  assert.doesNotMatch(message, /border-top-right-radius:/);
  assert.match(rule(message, '.bubble'), /border-radius: var\(--r-bubble\)/);
  for (const css of [composer, message]) {
    assert.match(rule(css, '.att .aline'), /border-radius: 0 0 var\(--r-inner\) var\(--r-inner\)/);
  }
  assert.match(base, /border-radius: var\(--r-inset\)/);
  assert.doesNotMatch(composer + directory, /transition: all/, 'radius changes must apply synchronously to all controls');
});

test('round status indicators keep their geometry and the global radius remains adjustable', async () => {
  const [base, side, settings] = await Promise.all([read('style.css'), read('components/SidePanel.vue'), read('components/Settings.vue')]);
  for (const selector of ['.spin', '.dot']) assert.match(rule(base, selector), /border-radius: 50%/);
  assert.match(rule(side, '.st'), /border-radius: 50%/);
  assert.match(settings, /\['radius', '全局圆角', 0, 20, 1/);
  assert.doesNotMatch(settings, /radius-tip/);
});
