// URL 路由与锚点解析/构造（纯函数，不依赖 DOM，便于测试）
// 路径：/sessions/<sessionId>
// 查询：?file=<相对或绝对路径>[&diff=working|staged|head][&line=<行号>]
// 锚点：#<entryId> | #tool-<toolCallId> | #<entryId>/<heading-slug> | #L<行号>

const SESSION_PATH_RE = /^\/sessions\/([^/]+)\/?$/;
const DIFF_MODES = new Set(['working', 'staged', 'head']);

function safeDecode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** 把 Markdown 标题文本转成稳定的 URL 锚点 slug（保留中文、字母、数字与连字符） */
export function slugifyHeading(text) {
  const s = String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[`*_~[\]()<>!@#$%^&+=|\\:;"',.?/]+/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return s || 'section';
}

export function parseAnchor(hash) {
  const raw = String(hash || '').replace(/^#/, '').trim();
  if (!raw) return null;
  const decoded = safeDecode(raw);
  const lineMatch = /^L(\d+)$/i.exec(decoded);
  if (lineMatch) {
    const line = Number(lineMatch[1]);
    return line > 0 ? { raw: decoded, entryId: null, toolCallId: null, heading: null, line } : null;
  }
  if (decoded.startsWith('tool-')) {
    const toolCallId = decoded.slice(5).trim();
    return toolCallId ? { raw: decoded, entryId: null, toolCallId, heading: null, line: 0 } : null;
  }
  const slash = decoded.indexOf('/');
  if (slash > 0) {
    const entryId = decoded.slice(0, slash).trim();
    const heading = decoded.slice(slash + 1).trim();
    if (entryId && heading) return { raw: decoded, entryId, toolCallId: null, heading, line: 0 };
  }
  return { raw: decoded, entryId: decoded, toolCallId: null, heading: null, line: 0 };
}

export function formatAnchor({ entryId, toolCallId, heading, line } = {}) {
  if (line > 0 && !entryId && !toolCallId) return `L${Math.floor(line)}`;
  if (toolCallId) return `tool-${encodeURIComponent(toolCallId)}`;
  if (entryId && heading) return `${encodeURIComponent(entryId)}/${encodeURIComponent(heading)}`;
  if (entryId) return encodeURIComponent(entryId);
  return '';
}

export function parseRoute(urlLike) {
  let u;
  try {
    u = new URL(urlLike, 'http://localhost');
  } catch {
    return { sessionId: null, file: null, files: [], diff: null, line: 0, anchor: null, cwd: null, isNew: false };
  }
  const m = SESSION_PATH_RE.exec(u.pathname);
  const sessionId = m ? safeDecode(m[1]).trim() || null : null;
  const files = u.searchParams.getAll('file').map((v) => v.trim()).filter(Boolean);
  const file = files.length ? files[files.length - 1] : null;
  const diffRaw = (u.searchParams.get('diff') || '').trim();
  const diff = DIFF_MODES.has(diffRaw) ? diffRaw : null;
  const anchor = parseAnchor(u.hash);
  const lineParam = Number(u.searchParams.get('line')) || 0;
  const line = lineParam > 0 ? Math.floor(lineParam) : (anchor?.line || 0);
  const cwd = u.searchParams.get('cwd') || null;
  const isNew = u.searchParams.get('new') === '1';
  return { sessionId, file, files, diff, line, anchor, cwd, isNew };
}

/** 文件在当前 cwd 内时转成相对路径（统一用 /），不在 cwd 内则保留原路径 */
export function toUrlFileParam(absPath, cwd) {
  if (!absPath) return '';
  if (!cwd) return absPath;
  const norm = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '');
  const f = norm(absPath);
  const base = norm(cwd);
  if (!base) return absPath;
  const isWin = /^[a-zA-Z]:\//.test(base) || /^[a-zA-Z]:\//.test(f);
  const fCmp = isWin ? f.toLowerCase() : f;
  const bCmp = isWin ? base.toLowerCase() : base;
  if (fCmp.startsWith(bCmp + '/')) return f.slice(base.length + 1);
  return absPath;
}

/** 把 URL 中的 file 参数还原成绝对路径（相对路径基于 cwd 拼接） */
export function resolveUrlFileParam(fileParam, cwd, sep = '/') {
  const p = String(fileParam || '').trim();
  if (!p) return '';
  if (/^([a-zA-Z]:[\\/]|\\\\|\/)/.test(p)) return p;
  if (!cwd) return p;
  const base = String(cwd).replace(/[\\/]+$/, '');
  const s = sep || (base.includes('\\') ? '\\' : '/');
  const rel = s === '\\' ? p.replace(/\//g, '\\') : p.replace(/\\/g, '/');
  return `${base}${s}${rel.replace(/^[\\/]+/, '')}`;
}

export function buildRoute({ sessionId, file, diff, line = 0, anchor = null, cwd = null, isNew = false } = {}) {
  const path = sessionId ? `/sessions/${encodeURIComponent(sessionId)}` : '/';
  const params = new URLSearchParams();
  if (!sessionId && cwd) params.set('cwd', cwd);
  if (!sessionId && isNew) params.set('new', '1');
  if (file) {
    params.set('file', toUrlFileParam(file, cwd));
    if (diff && DIFF_MODES.has(diff)) params.set('diff', diff);
  }
  const qs = params.toString();
  let hash = '';
  if (file) {
    if (line > 0) hash = `#L${Math.floor(line)}`;
  } else if (anchor) {
    const formatted = typeof anchor === 'string' ? anchor.replace(/^#/, '') : formatAnchor(anchor);
    if (formatted) hash = `#${formatted}`;
  }
  return `${path}${qs ? `?${qs}` : ''}${hash}`;
}
