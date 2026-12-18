// 预览脚本只能拿到一个临时、只读的静态资源地址，不能拿到 Web UI 的 token。
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parse } from 'parse5';
import { exportPreview } from './preview-export.js';

const TTL = 60 * 60 * 1000;
const MEDIA = /\.(?:avif|bmp|gif|ico|jpe?g|png|svg|webp|apng|mp[34]|m4[av]|mov|ogg|ogv|oga|opus|wav|flac|aac|webm|vtt|woff2?|otf|ttf)$/i;
const allowed = (name) => MEDIA.test(name) || /\.(?:css|m?js)$/i.test(name) || /^(?:assets\/.*|data)\.json$/i.test(name);

// 自动预览不把整个代码仓库当作 JS 源站。仅放行页面声明过的脚本和专用 assets/ 下的模块。
function declaredScripts(source) {
  const names = new Set();
  if (!source || !/<script\b/i.test(source)) return names;
  const stack = [parse(source)];
  while (stack.length) {
    const node = stack.pop();
    if (node.tagName === 'script') {
      const src = node.attrs.find((a) => a.name === 'src')?.value;
      if (src) {
        try {
          const url = new URL(src, 'https://preview.invalid/');
          if (url.origin === 'https://preview.invalid') names.add(decodeURIComponent(url.pathname.slice(1)));
        } catch { /* 浏览器也无法加载的地址 */ }
      }
    }
    for (const child of node.childNodes || []) stack.push(child);
  }
  return names;
}
const validName = (name) => name && !/[\\:\x00-\x1f]/.test(name) && name.split('/').every((s) => s && !s.startsWith('.') && !/[. ]$/.test(s) && !/^(?:node_modules|__pycache__)$/i.test(s));

// 在检查过的目录里逐层拒绝链接和 junction，既不跟随外部路径，也不让别名绕过类型限制。
async function checked(root, name, entry = false) {
  if (!validName(name) || !(entry ? /\.html?$/i.test(name) : allowed(name))) throw new Error('不支持的预览路径或文件类型');
  let file = root;
  let stat;
  for (const part of name.split('/')) {
    file = path.join(file, part);
    stat = await fs.lstat(file);
    if (stat.isSymbolicLink()) throw new Error('预览不支持符号链接');
  }
  if (!stat.isFile() || path.relative(file, await fs.realpath(file)) !== '') throw new Error('预览路径无效');
  return { file, size: stat.size };
}

export function previewService() {
  const grants = new Map();
  function lookup(id) {
    const grant = grants.get(id);
    if (!grant || grant.until <= Date.now()) {
      grants.delete(id);
      throw new Error('预览已过期，请重新运行');
    }
    grant.until = Date.now() + TTL;
    return grant;
  }
  // 仅这个 GET 公开给 opaque-origin iframe。即使直接打开 SVG 等资源，也不能以应用身份执行脚本。
  async function asset(req, res) {
    res.set({ 'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'", 'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer', 'Access-Control-Allow-Origin': '*' });
    try {
      const { root, scripts } = lookup(req.params.id);
      const name = req.params.parts.join('/');
      if (scripts && /\.m?js$/i.test(name) && !name.startsWith('assets/') && !scripts.has(name)) return res.status(404).end();
      const { file } = await checked(root, name);
      res.sendFile(file, { dotfiles: 'allow' }, (err) => { if (err && !res.headersSent) res.status(404).end(); });
    } catch { res.status(404).end(); }
  }
  function register(app, wrap) {
    app.post('/api/preview', wrap(async (req, res) => {
      const { base, src = '', inline = '', standalone } = req.body || {};
      if (typeof base !== 'string' || !path.isAbsolute(base) || typeof src !== 'string' || typeof inline !== 'string') throw new Error('缺少预览工作目录');
      let root = await fs.realpath(base);
      if (!(await fs.stat(root)).isDirectory()) throw new Error('预览工作目录无效');
      let source;
      if (src) {
        const name = src.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
        const { file, size } = await checked(root, name, true);
        if (size > 10 * 1024 * 1024) throw new Error('正文只支持 10 MB 以内的 HTML 文件');
        source = await fs.readFile(file, 'utf8');
        root = path.dirname(file);
      }
      for (const [key, grant] of grants) if (grant.until <= Date.now()) grants.delete(key);
      if (grants.size >= 1024) grants.delete(grants.keys().next().value);
      const id = randomUUID();
      const scripts = standalone === true && !src ? null : declaredScripts(source ?? inline);
      grants.set(id, { root, scripts, until: Date.now() + TTL });
      res.set('Cache-Control', 'no-store').json({ id, source });
    }));
    app.post('/api/preview/export', wrap(async (req, res) => {
      const { id, source, format } = req.body || {};
      if (typeof source !== 'string' || !['zip', 'single'].includes(format)) throw new Error('无效的导出参数');
      const { root } = lookup(id);
      await exportPreview(res, source, format, (name) => checked(root, name));
    }));
  }
  return { asset, register };
}
