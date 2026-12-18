import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs/promises';

async function loadRenderMarkdown() {
  const noop = () => {};
  const context = vm.createContext({
    DOMParser: class {
      parseFromString(html) {
        return { querySelectorAll: () => [], body: { innerHTML: html } };
      }
    },
  });
  const synthetic = (values) =>
    new vm.SyntheticModule(
      Object.keys(values),
      function () {
        for (const [key, value] of Object.entries(values)) this.setExport(key, value);
      },
      { context },
    );
  const util = new vm.SourceTextModule(await fs.readFile(new URL('../web/src/util.js', import.meta.url), 'utf8'), { context });
  await util.link(async (name) => {
    if (name === './api.js') return synthetic({ rawUrl: (p) => `/api/fs/raw?path=${encodeURIComponent(p)}` });
    if (name === 'dompurify') return synthetic({ default: { addHook: noop, sanitize: (html) => html } });
    return synthetic(await import(name === './icons.js' ? '../web/src/icons.js' : name));
  });
  await util.evaluate();
  return util.namespace.renderMarkdown;
}

const renderMarkdown = await loadRenderMarkdown();
const md = (src) => renderMarkdown(src, '').trim();

test('single tilde ranges and approximations do not trigger strikethrough', () => {
  assert.equal(md('10~20 和 30~40'), '<p>10~20 和 30~40</p>');
  assert.equal(md('8:00~9:00 或 14:00~15:00'), '<p>8:00~9:00 或 14:00~15:00</p>');
  assert.equal(md('约~50ms到~100ms'), '<p>约~50ms到~100ms</p>');
  assert.equal(md('1~2个，3~4个'), '<p>1~2个，3~4个</p>');
  assert.equal(md('~foo~'), '<p>~foo~</p>');
  assert.equal(md('~/a 和 ~/b'), '<p>~/a 和 ~/b</p>');
  assert.equal(md('10~20 ~~已删除~~ 30~40'), '<p>10~20 <del>已删除</del> 30~40</p>');
  assert.equal(md('~~10~20~~ 改成 20~30'), '<p><del>10~20</del> 改成 20~30</p>');
});

test('double tilde strikethrough works in CJK text adjacent to punctuation, code, and formatting', () => {
  assert.equal(md('~~中文~~'), '<p><del>中文</del></p>');
  assert.equal(md('中文~~（删除）~~中文'), '<p>中文<del>（删除）</del>中文</p>');
  assert.equal(md('参考~~《旧文档》~~即可'), '<p>参考<del>《旧文档》</del>即可</p>');
  assert.equal(md('中文~~删除（旧）~~中文'), '<p>中文<del>删除（旧）</del>中文</p>');
  assert.equal(md('中文~~删除！~~中文'), '<p>中文<del>删除！</del>中文</p>');
  assert.equal(md('中文~~“旧的”~~中文'), '<p>中文<del>“旧的”</del>中文</p>');
  assert.equal(md('价格~~$100~~改为 $80'), '<p>价格<del>$100</del>改为 $80</p>');
  assert.equal(md('中文~~`code`~~中文'), '<p>中文<del><code>code</code></del>中文</p>');
  assert.equal(md('中文~~**粗体**~~中文'), '<p>中文<del><strong>粗体</strong></del>中文</p>');
  assert.equal(md('中文~~*斜体*~~中文'), '<p>中文<del><em>斜体</em></del>中文</p>');
  assert.equal(md('**~~加粗删除~~**'), '<p><strong><del>加粗删除</del></strong></p>');
  assert.equal(md('中文~~[链接](https://example.com)~~中文'), '<p>中文<del><a href="https://example.com" target="_blank" rel="noopener">链接</a></del>中文</p>');
});

test('double tilde respects whitespace, escapes, code spans, multi-tildes, and multiple spans', () => {
  assert.equal(md('~~ a ~~'), '<p>~~ a ~~</p>');
  assert.equal(md('~~ a~~'), '<p>~~ a~~</p>');
  assert.equal(md('~~a ~~'), '<p>~~a ~~</p>');
  assert.equal(md('~~未闭合'), '<p>~~未闭合</p>');
  assert.equal(md('~~未闭合 ~~已闭合~~'), '<p>~~未闭合 <del>已闭合</del></p>');
  assert.equal(md('~~a~~ ~~b~~'), '<p><del>a</del> <del>b</del></p>');
  assert.equal(md('~~a~~和~~b~~'), '<p><del>a</del>和<del>b</del></p>');
  assert.equal(md('~~a `~~` b~~'), '<p><del>a <code>~~</code> b</del></p>');
  assert.equal(md('~~a\\~~~'), '<p><del>a~</del></p>');
  assert.equal(md('~~a\\~~b~~'), '<p><del>a~~b</del></p>');
  assert.equal(md('~~a\\\\~~'), '<p><del>a\\</del></p>');
  assert.equal(md('a ~~~不是删除~~~ b'), '<p>a ~~~不是删除~~~ b</p>');
  assert.equal(md('~~a~~~b~~'), '<p><del>a~~~b</del></p>');
  assert.equal(md('~~a~~~'), '<p>~~a~~~</p>');
  assert.equal(md('~~第一行\n第二行~~'), '<p><del>第一行<br>第二行</del></p>');
  assert.equal(md('~~😀~~'), '<p><del>😀</del></p>');
});
