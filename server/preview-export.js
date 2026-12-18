// 只收集 HTML/CSS 明确引用的依赖，不递归打包工作目录，也不执行模型的脚本。
import fs from 'node:fs/promises';
import mime from 'mime-types';
import { parse, serialize } from 'parse5';
import yazl from 'yazl';

const BASE = 'https://preview.invalid/root/';
async function replaceUrls(text, pattern, resolve) {
  let result = '', last = 0;
  for (const m of text.matchAll(pattern)) {
    const value = m[2].trim();
    const replacement = value ? await resolve(value) : '';
    const start = m[0].lastIndexOf(value);
    result += text.slice(last, m.index) + m[0].slice(0, start) + replacement + m[0].slice(start + value.length);
    last = m.index + m[0].length;
  }
  return result + text.slice(last);
}

export async function exportPreview(res, source, format, checked) {
  const single = format === 'single';
  const files = new Map();
  const active = new Set();
  let bytes = 0, embedded = 0;
  // 常见的 url(foo)、url("foo")、@import 'foo'。相对地址以引用它的样式表为准。
  const css = (text, base) => replaceUrls(text, /(?:url\(\s*|@import\s+)(["']?)([^"'()\r\n]+)\1/gi, (url) => collect(url, base));
  async function collect(value, base = BASE) {
    if (!value || /^(?:#|data:)/i.test(value)) return value;
    const url = new URL(value, base);
    if (!url.href.startsWith(BASE)) throw new Error(`无法离线导出外部资源：${value.slice(0, 100)}`);
    const name = decodeURIComponent(url.pathname.slice('/root/'.length));
    if (active.has(name)) throw new Error('样式表出现循环引用');
    if (!files.has(name)) {
      if (files.size >= 500 || active.size >= 12) throw new Error('依赖过多，请缩小导出范围');
      const asset = await checked(name);
      bytes += asset.size;
      if (bytes > (single ? 24 : 512) * 1024 * 1024) throw new Error(single ? '单文件依赖超过 24 MB，请改用 ZIP' : 'ZIP 依赖超过 512 MB');
      active.add(name);
      if (single || /\.css$/i.test(name)) {
        if (/\.css$/i.test(name) && asset.size > 4 * 1024 * 1024) throw new Error('样式表超过 4 MB');
        let data = await fs.readFile(asset.file);
        if (/\.css$/i.test(name)) {
          const text = await css(data.toString('utf8'), url);
          if (single) data = Buffer.from(text);
        }
        if (single) {
          asset.data = `data:${mime.lookup(name) || 'application/octet-stream'};base64,${data.toString('base64')}`;
        }
      }
      active.delete(name);
      files.set(name, asset);
    }
    if (!single) return value;
    const data = files.get(name).data;
    // 同一张图片在多个位置内嵌、嵌套 CSS 再编码时，也要累计实际输出量。
    embedded += data.length;
    if (embedded > 48 * 1024 * 1024) throw new Error('单文件内嵌内容过大，请改用 ZIP');
    return data + url.hash;
  }
  async function walk(node) {
    const tag = node.tagName;
    const attrs = node.attrs || [];
    const styleLink = tag === 'link' && attrs.some((a) => a.name === 'rel' && /stylesheet|icon/i.test(a.value));
    if (tag === 'base') throw new Error('离线导出请使用相对路径，不要设置 base');
    for (const attr of attrs) {
      if (attr.name === 'style') attr.value = await css(attr.value, BASE);
      if ((attr.name === 'src' && /^(img|video|audio|source|track|script|input)$/.test(tag)) ||
          (attr.name === 'poster' && tag === 'video') || (attr.name === 'href' && (styleLink || tag === 'image'))) {
        attr.value = await collect(attr.value.trim());
      }
      if (attr.name === 'srcset' && !attr.value.includes('data:')) {
        attr.value = await replaceUrls(attr.value, /(^|,\s*)([^\s,]+)/g, (value) => collect(value));
      }
    }
    for (const child of node.childNodes || []) {
      if (tag === 'style' && child.nodeName === '#text') child.value = await css(child.value, BASE);
      else await walk(child);
    }
  }
  const doc = parse(source);
  await walk(doc);
  res.set('Cache-Control', 'no-store');
  if (single) {
    const doctype = doc.childNodes.some((node) => node.nodeName === '#documentType') ? '' : '<!doctype html>';
    res.attachment('index.html').send('\uFEFF' + doctype + serialize(doc));
    return;
  }
  const zip = new yazl.ZipFile();
  zip.addBuffer(Buffer.from('\uFEFF' + source.replace(/^\uFEFF/, '')), 'index.html');
  for (const [name, { file }] of files) zip.addFile(file, name);
  res.attachment('preview.zip');
  zip.on('error', (error) => res.destroy(error));
  zip.outputStream.pipe(res);
  zip.end();
}
