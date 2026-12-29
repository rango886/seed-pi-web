// 读取 pi 的会话文件（JSONL），给历史面板用。
// 只依赖文档里的会话文件格式：第一行是 header，后面是 entry。
//
// 性能要点（会话文件加起来可能上 GB）：
// 1. 先只读每个文件的第一行（header）拿到 cwd，按目录过滤，只深入扫描需要的文件
// 2. 深入扫描时按字节流式读，只看每行开头几百字节判断类型，不对大行做 JSON.parse
// 3. 会话文件只会往后追加：记住扫到的字节位置，下次只读新增部分
// 4. 扫描结果存到磁盘缓存，后端重启后不用重新扫一遍
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { branchOf, conversationOf, selectionOf, usageOf } from './conversation.js';
import { estimateContext } from './context-usage.js';
import { MIN_SIZE as BLOB_MIN_SIZE, externalizeMessage, registerFileBlob, setFileBlobMime } from './blobs.js';

export function agentDir() {
  return process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi', 'agent');
}

/** 可能存放会话的根目录（环境变量 > settings.json > 默认） */
export async function sessionRoots(extra = []) {
  const roots = new Set();
  if (process.env.PI_CODING_AGENT_SESSION_DIR) roots.add(path.resolve(process.env.PI_CODING_AGENT_SESSION_DIR));
  try {
    const s = JSON.parse(await fs.readFile(path.join(agentDir(), 'settings.json'), 'utf8'));
    if (typeof s.sessionDir === 'string' && path.isAbsolute(s.sessionDir.replace(/^~/, os.homedir()))) {
      roots.add(path.resolve(s.sessionDir.replace(/^~/, os.homedir())));
    }
  } catch {}
  roots.add(path.join(agentDir(), 'sessions'));
  for (const r of extra) if (r) roots.add(path.resolve(r));
  return [...roots];
}

// ---------- 缓存：file -> { size, mtimeMs, head, body } ----------
// head: { id, cwd, created, parentSession }（header 不会变）
// body: { offset, name, firstUser, messages }（offset = 已扫描到的字节位置，总在换行符之后）
const CACHE_FILE = path.join(os.tmpdir(), 'seed-pi-web-sessions-cache-v4.json'); // v4：统一条数为全部可见条目（含工具调用）并拆分明细
const cache = new Map();
try {
  const saved = JSON.parse(fsSync.readFileSync(CACHE_FILE, 'utf8'));
  for (const [k, v] of Object.entries(saved)) cache.set(k, v);
} catch {}

let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    try {
      await fs.writeFile(CACHE_FILE, JSON.stringify(Object.fromEntries(cache)));
    } catch {}
  }, 2000);
  saveTimer.unref?.();
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter((c) => c.type === 'text').map((c) => c.text).join(' ');
  return '';
}

// 网页发消息时拼的附件路径块：当会话标题时去掉，只剩附件的话就列文件名
function titleOf(text) {
  const names = [];
  const rest = text.replace(/<attachments>([\s\S]*?)<\/attachments>/g, (_, body) => {
    for (const m of body.matchAll(/^\[\d+\]\s+\w+:\s+(.+)$/gm)) names.push(m[1].trim().split(/[\\/]/).filter(Boolean).pop());
    return ' ';
  });
  const t = rest.replace(/\s+/g, ' ').trim();
  return t || (names.length ? `[附件] ${names.join(', ')}` : '');
}

/** 限制并发：同时打开太多大文件会把内存和磁盘都挤爆 */
async function mapLimit(items, limit, fn) {
  let i = 0;
  const worker = async () => {
    while (i < items.length) {
      const idx = i++;
      await fn(items[idx], idx);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

async function readHead(file) {
  const fh = await fs.open(file, 'r');
  try {
    const { buffer, bytesRead } = await fh.read(Buffer.alloc(64 * 1024), 0, 64 * 1024, 0);
    const buf = buffer.subarray(0, bytesRead);
    const nl = buf.indexOf(10);
    const e = JSON.parse(buf.subarray(0, nl < 0 ? buf.length : nl).toString('utf8'));
    if (e.type !== 'session') return null;
    return { id: e.id, cwd: e.cwd || '', created: e.timestamp, parentSession: e.parentSession || null };
  } catch {
    return null;
  } finally {
    await fh.close();
  }
}

const TYPE_RE = /^\{"type":"([^"]+)"/;
const ROLE_RE = /"message":\{"role":"([^"]+)"/;
const MODEL_RE = /"model":"([^"]+)"/;
const TOOLCALL_TYPE_RE = /"type"\s*:\s*"toolCall"/g;
const TEXT_TYPE_RE = /"type"\s*:\s*"text"/;
const STOP_ERR_RE = /"stopReason"\s*:\s*"(error|aborted|length)"/;

function countAssistantEntry(line, parse) {
  // 普通助手行直接 JSON.parse 精确计数；超大异常行用正则兜底，避免内存峰值
  if (line.length < 2 * 1024 * 1024) {
    const e = parse();
    if (e?.message) {
      const m = e.message;
      const content = m.content;
      const hasText = typeof content === 'string'
        ? !!content.trim()
        : Array.isArray(content) && content.some((b) => b?.type === 'text' && !!(b.text || '').trim());
      const isErrOrAbort = !!(m.stopReason && m.stopReason !== 'stop' && m.stopReason !== 'toolUse');
      const toolCalls = Array.isArray(content) ? content.filter((b) => b?.type === 'toolCall').length : 0;
      return { hasReply: hasText || isErrOrAbort, toolCalls };
    }
  }
  const s = line.toString('utf8');
  const toolCalls = (s.match(TOOLCALL_TYPE_RE) || []).length;
  const hasReply = TEXT_TYPE_RE.test(s) || STOP_ERR_RE.test(s);
  return { hasReply, toolCalls };
}

/** 处理一行（Buffer）。只看开头判断类型，需要内容时才完整解析 */
function scanLine(line, body) {
  if (line.length < 2) return;
  const head = line.subarray(0, 600).toString('utf8');
  let type = TYPE_RE.exec(head)?.[1];
  let parsed = null;
  const parse = () => {
    if (parsed === null) {
      try {
        parsed = JSON.parse(line.toString('utf8'));
      } catch {
        parsed = false;
      }
    }
    return parsed;
  };
  if (!type) type = parse()?.type; // 字段顺序和预期不一样：老老实实解析
  if (type === 'session_info') {
    const e = parse();
    if (e) body.name = e.name || null;
  } else if (type === 'model_change') {
    const e = parse();
    if (e?.modelId) body.model = e.modelId;
  } else if (type === 'thinking_level_change') {
    const e = parse();
    if (e?.thinkingLevel) body.thinkingLevel = e.thinkingLevel;
  } else if (type === 'compaction') {
    body.otherEntries = (body.otherEntries || 0) + 1;
    body.messages++;
  } else if (type === 'branch_summary') {
    const e = parse();
    if (e?.summary) {
      body.otherEntries = (body.otherEntries || 0) + 1;
      body.messages++;
    }
  } else if (type === 'custom_message') {
    const e = parse();
    if (e && e.display !== false) {
      body.otherEntries = (body.otherEntries || 0) + 1;
      body.messages++;
    }
  } else if (type === 'message') {
    let role = ROLE_RE.exec(head)?.[1];
    if (!role) role = parse()?.message?.role;
    if (role === 'user') {
      body.userMessages = (body.userMessages || 0) + 1;
      body.messages++;
      if (!body.firstUser) {
        const e = parse();
        if (e) body.firstUser = titleOf(textOf(e.message?.content)).slice(0, 200);
      }
    } else if (role === 'assistant') {
      const tail = line.length > 800 ? line.subarray(line.length - 800).toString('utf8') : head;
      const m = MODEL_RE.exec(tail)?.[1] || MODEL_RE.exec(head)?.[1];
      if (m) body.model = m;
      const { hasReply, toolCalls } = countAssistantEntry(line, parse);
      if (hasReply) {
        body.assistantMessages = (body.assistantMessages || 0) + 1;
        body.messages++;
      }
      if (toolCalls > 0) {
        body.toolCalls = (body.toolCalls || 0) + toolCalls;
        body.messages += toolCalls;
      }
    } else if (role === 'bashExecution') {
      body.otherEntries = (body.otherEntries || 0) + 1;
      body.messages++;
    }
  }
}

const CHUNK = 4 * 1024 * 1024;
/** 从 body.offset 开始往后扫，扫到最后一个完整的行为止 */
async function scanBody(file, size, prev) {
  const body = prev
    ? { ...prev }
    : { offset: 0, name: null, firstUser: '', messages: 0, userMessages: 0, assistantMessages: 0, toolCalls: 0, otherEntries: 0, model: null, thinkingLevel: null };
  const fh = await fs.open(file, 'r');
  try {
    let pos = body.offset;
    let parts = []; // 跨块的未完整行
    const buf = Buffer.alloc(CHUNK);
    while (pos < size) {
      const { bytesRead } = await fh.read(buf, 0, Math.min(CHUNK, size - pos), pos);
      if (!bytesRead) break;
      const chunk = buf.subarray(0, bytesRead);
      let start = 0;
      let nl;
      while ((nl = chunk.indexOf(10, start)) !== -1) {
        const piece = chunk.subarray(start, nl);
        const line = parts.length ? Buffer.concat([...parts, piece]) : piece;
        parts = [];
        scanLine(line, body);
        start = nl + 1;
        body.offset = pos + start;
      }
      if (start < bytesRead) parts.push(Buffer.from(chunk.subarray(start))); // 复制一份，buf 会被复用
      pos += bytesRead;
    }
  } finally {
    await fh.close();
  }
  return body;
}

/** 拿到文件的缓存记录，必要时更新 head；deep=true 时连 body 一起更新 */
const inflight = new Map();
async function getEntry(file, deep) {
  const key = `${file}|${deep ? 1 : 0}`;
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    const st = await fs.stat(file);
    let e = cache.get(file);
    if (e && st.size < (e.body?.offset ?? e.size)) e = null; // 文件变小了：被重写过，从头来
    if (!e || !e.head) {
      const head = await readHead(file);
      if (!head) return null;
      e = { size: st.size, mtimeMs: st.mtimeMs, head, body: null };
      cache.set(file, e);
      scheduleSave();
    }
    if (e.size !== st.size || e.mtimeMs !== st.mtimeMs) {
      e.size = st.size;
      e.mtimeMs = st.mtimeMs;
      scheduleSave();
    }
    if (deep && (!e.body || e.body.offset < st.size)) {
      e.body = await scanBody(file, st.size, e.body);
      scheduleSave();
    }
    return e;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

function toInfo(file, e) {
  const b = e.body || { name: null, firstUser: '', messages: 0, userMessages: 0, assistantMessages: 0, toolCalls: 0, otherEntries: 0, model: null, thinkingLevel: null };
  return {
    file,
    id: e.head.id,
    cwd: e.head.cwd,
    created: e.head.created,
    modified: new Date(e.mtimeMs).toISOString(),
    name: b.name,
    title: b.name || b.firstUser || '(空会话)',
    messages: b.messages,
    userMessages: b.userMessages || 0,
    assistantMessages: b.assistantMessages || 0,
    toolCalls: b.toolCalls || 0,
    otherEntries: b.otherEntries || 0,
    model: b.model || null,
    thinkingLevel: b.thinkingLevel || null,
    size: e.size || 0,
    parentSession: e.head.parentSession,
  };
}

async function walk(dir, depth, out) {
  let ents;
  try {
    ents = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  await Promise.all(
    ents.map(async (ent) => {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory() && depth > 0) await walk(p, depth - 1, out);
      else if (ent.isFile() && ent.name.endsWith('.jsonl')) out.push(p);
    }),
  );
}

async function allFiles(roots) {
  const files = [];
  for (const r of roots) await walk(r, 1, files);
  const uniq = [...new Set(files)];
  // 已经不存在的文件从缓存里清掉
  const set = new Set(uniq);
  for (const k of cache.keys()) if (!set.has(k) && roots.some((r) => k.startsWith(r))) cache.delete(k);
  return uniq;
}

export const samePath = (a, b) => {
  const n = (p) => path.resolve(p || '').replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
};

// ---------- 快照解析加速：大图片在 Buffer 阶段就替换成文件偏移 blob，避免把几十 MB base64 喂给 JSON.parse ----------
const IMAGE_MARKER = Buffer.from('"image"');
const DATA_KEY = Buffer.from('"data"');
const isWs = (b) => b === 32 || b === 9 || b === 13 || b === 10;
const isBase64Byte = (b) =>
  (b >= 65 && b <= 90) || (b >= 97 && b <= 122) || (b >= 48 && b <= 57) || b === 43 || b === 47 || b === 61 || b === 45 || b === 95;

function parseSnapshotLine(lineBuf, lineStartOffset, file) {
  let start = 0;
  let end = lineBuf.length;
  while (start < end && isWs(lineBuf[start])) start++;
  while (end > start && isWs(lineBuf[end - 1])) end--;
  if (end <= start) return null;

  // 普通文本/代码行直接 JSON.parse；只有可能含大图的长行才扫描 base64 区间
  if (lineBuf.length >= BLOB_MIN_SIZE * 2 && lineBuf.includes(IMAGE_MARKER)) {
    const spliced = [];
    const chunks = [];
    let outPos = 0;
    let cursor = start;
    while (cursor < end) {
      const pos = lineBuf.indexOf(DATA_KEY, cursor);
      if (pos < 0 || pos >= end) break;
      cursor = pos + DATA_KEY.length;
      // 键名前面（跳过空白）必须是 '{' 或 ','，确保不是字符串字面量内部
      let prev = pos - 1;
      while (prev >= start && isWs(lineBuf[prev])) prev--;
      if (prev < start || (lineBuf[prev] !== 123 && lineBuf[prev] !== 44)) continue;
      let p = cursor;
      while (p < end && isWs(lineBuf[p])) p++;
      if (p >= end || lineBuf[p] !== 58) continue; // ':'
      p++;
      while (p < end && isWs(lineBuf[p])) p++;
      if (p >= end || lineBuf[p] !== 34) continue; // '"'
      const valStart = p + 1;
      const valEnd = lineBuf.indexOf(34, valStart);
      if (valEnd < 0 || valEnd >= end) break;
      const len = valEnd - valStart;
      if (len < BLOB_MIN_SIZE) {
        cursor = valEnd + 1;
        continue;
      }
      // base64 绝不含反斜杠或非 base64 字符；碰到任意异常字符就跳过，绝不误伤普通文本
      let ok = true;
      for (let j = valStart; j < valEnd; j++) {
        if (!isBase64Byte(lineBuf[j])) {
          ok = false;
          break;
        }
      }
      if (!ok) {
        cursor = valEnd + 1;
        continue;
      }
      const id = registerFileBlob({ file, start: lineStartOffset + valStart, length: len });
      spliced.push(id);
      chunks.push(lineBuf.subarray(outPos, pos), Buffer.from(`"blob":"${id}"`));
      outPos = valEnd + 1;
      cursor = valEnd + 1;
    }

    if (spliced.length) {
      chunks.push(lineBuf.subarray(outPos));
      try {
        const e = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const content = e?.type === 'message' ? e.message?.content : e?.type === 'custom_message' ? e.content : null;
        const found = new Set();
        if (Array.isArray(content)) {
          for (const b of content) {
            if (b?.type === 'image' && typeof b.blob === 'string') {
              found.add(b.blob);
              setFileBlobMime(b.blob, b.mimeType || '');
            }
          }
        }
        // 确认每个被替换的区间都确实落在图片块里，否则退回完整解析
        if (spliced.every((id) => found.has(id))) return e;
      } catch {}
    }
  }

  let e;
  try {
    e = JSON.parse(lineBuf.subarray(start, end).toString('utf8'));
  } catch {
    return null;
  }
  if (e?.type === 'message' && e.message) e.message = externalizeMessage(e.message);
  else if (e?.type === 'custom_message' && Array.isArray(e.content)) {
    const ext = externalizeMessage({ content: e.content });
    if (ext.content !== e.content) e.content = ext.content;
  }
  return e;
}

const SNAP_CACHE_MAX = 24;
const snapCache = new Map(); // file -> { size, mtimeMs, snap }
const snapInflight = new Map();

const cloneSnapView = (snap) => ({ ...snap, state: { ...snap.state } });

export function invalidateSnapshot(file) {
  if (file) snapCache.delete(file);
}

/** 读会话文件里的消息（目录已消失时，网页只能只读展示） */
/**
 * 不起 pi 进程，直接从会话文件里读出“打开这个会话时 pi 会给的东西”：
 * 当前分支上的消息、模型、思考强度、会话名、用量统计。
 * 规则照着 pi 的 session-manager 来：最后一条 entry 就是当前位置（leaf），顺着 parentId 往回走就是当前分支；
 * 分支上有压缩的话，压缩之前只留 firstKeptEntryId 开始的那些
 */
export async function readSessionSnapshot(file) {
  let st;
  try {
    st = await fs.stat(file);
  } catch (e) {
    snapCache.delete(file);
    throw e;
  }
  const hit = snapCache.get(file);
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) {
    snapCache.delete(file);
    snapCache.set(file, hit);
    return cloneSnapView(hit.snap);
  }

  const inflightKey = `${file}|${st.size}|${st.mtimeMs}`;
  if (snapInflight.has(inflightKey)) return cloneSnapView(await snapInflight.get(inflightKey));

  const p = (async () => {
    let head = null;
    const entries = [];
    const fh = await fs.open(file, 'r');
    try {
      let pos = 0;
      let parts = [];
      let lineStart = 0;
      const buf = Buffer.alloc(CHUNK);
      while (pos < st.size) {
        const { bytesRead } = await fh.read(buf, 0, Math.min(CHUNK, st.size - pos), pos);
        if (!bytesRead) break;
        const chunk = buf.subarray(0, bytesRead);
        let start = 0;
        let nl;
        while ((nl = chunk.indexOf(10, start)) !== -1) {
          const piece = chunk.subarray(start, nl);
          let line;
          let offset;
          if (parts.length) {
            line = Buffer.concat([...parts, piece]);
            offset = lineStart;
            parts = [];
          } else {
            line = piece;
            offset = pos + start;
          }
          const e = parseSnapshotLine(line, offset, file);
          if (e) {
            if (e.type === 'session') head ??= e;
            else if (e.id) entries.push(e);
          }
          start = nl + 1;
        }
        if (start < bytesRead) {
          if (!parts.length) lineStart = pos + start;
          parts.push(Buffer.from(chunk.subarray(start)));
        }
        pos += bytesRead;
      }
      if (parts.length) {
        const e = parseSnapshotLine(Buffer.concat(parts), lineStart, file);
        if (e) {
          if (e.type === 'session') head ??= e;
          else if (e.id) entries.push(e);
        }
      }
    } finally {
      await fh.close();
    }

    const branch = branchOf(entries);
    const { model, thinkingLevel } = selectionOf(branch);
    const conversation = conversationOf(entries);

    // 压缩：只留最后一次压缩的摘要 + firstKeptEntryId 起保留下来的 + 压缩之后的
    let picked = branch;
    const ci = branch.findLastIndex((e) => e.type === 'compaction');
    if (ci >= 0) {
      const c = branch[ci];
      const keepFrom = branch.findIndex((e) => e.id === c.firstKeptEntryId);
      const kept = keepFrom >= 0 && keepFrom < ci ? branch.slice(keepFrom, ci).filter((e) => !(e.type === 'message' && e.message?.role === 'system')) : [];
      picked = [c, ...kept, ...branch.slice(ci + 1)];
    }
    const ts = (t) => new Date(t).getTime();
    const messages = [];
    for (const e of picked) {
      if (e.type === 'message' && e.message) {
        const m = e.message;
        messages.push({ ...m, ...(m.content == null && m.role !== 'system' ? { content: [] } : {}), _entryId: e.id });
      } else if (e.type === 'custom_message') {
        messages.push({ role: 'custom', customType: e.customType, content: e.content ?? [], display: e.display, details: e.details, timestamp: ts(e.timestamp), _entryId: e.id });
      } else if (e.type === 'branch_summary' && e.summary) {
        messages.push({ role: 'branchSummary', summary: e.summary, fromId: e.fromId, timestamp: ts(e.timestamp), _entryId: e.id });
      } else if (e.type === 'compaction') {
        messages.push({ role: 'compactionSummary', summary: e.summary, tokensBefore: e.tokensBefore, timestamp: ts(e.timestamp), _entryId: e.id });
      }
    }

    // Actual spend includes every entry once, not the sum of leaf-path totals.
    const totals = usageOf(entries);
    const sessionName = entries.findLast((e) => e.type === 'session_info')?.name || null;
    const snap = {
      cwd: head?.cwd || null,
      messages,
      state: { model, thinkingLevel, sessionName, sessionFile: file, sessionId: head?.id || null, isStreaming: false, isCompacting: false },
      conversation,
      stats: { sessionFile: file, sessionId: head?.id || null, ...totals, branchStats: conversation.branchStats, leafId: conversation.leafId, contextEstimate: estimateContext(branch) },
    };
    snapCache.delete(file);
    snapCache.set(file, { size: st.size, mtimeMs: st.mtimeMs, snap });
    if (snapCache.size > SNAP_CACHE_MAX) snapCache.delete(snapCache.keys().next().value);
    return snap;
  })().finally(() => snapInflight.delete(inflightKey));

  snapInflight.set(inflightKey, p);
  return cloneSnapView(await p);
}

/** 还没有会话文件的新会话：从 pi 的设置里猜启动时会用哪个模型（全局设置 < 项目里的 .pi/settings.json） */
export async function defaultState(cwd) {
  const s = {};
  for (const f of [path.join(agentDir(), 'settings.json'), path.join(cwd, '.pi', 'settings.json')]) {
    try {
      Object.assign(s, JSON.parse(await fs.readFile(f, 'utf8')));
    } catch {}
  }
  return {
    model: s.defaultProvider && s.defaultModel ? { provider: s.defaultProvider, id: s.defaultModel } : null,
    thinkingLevel: s.defaultThinkingLevel || 'medium',
    sessionName: null,
    sessionFile: null,
    sessionId: null,
    isStreaming: false,
    isCompacting: false,
  };
}

export async function listSessions({ cwd, roots }) {
  const files = await allFiles(roots);
  // 第一步：只读 header，按目录过滤
  const heads = [];
  await mapLimit(files, 32, async (f) => {
    try {
      const e = await getEntry(f, false);
      if (e && (!cwd || samePath(e.head.cwd, cwd))) heads.push(f);
    } catch {}
  });
  // 第二步：只扫描需要的文件（大多命中缓存，只读新增的部分）
  const list = [];
  await mapLimit(heads, 4, async (f) => {
    try {
      const e = await getEntry(f, true);
      if (e) list.push(toInfo(f, e));
    } catch {}
  });
  list.sort((a, b) => (a.modified < b.modified ? 1 : -1));
  return list;
}

/** 最近用过的目录：只需要 header 和修改时间，不用扫描内容 */
export async function recentDirs(roots) {
  const files = await allFiles(roots);
  const all = [];
  await mapLimit(files, 32, async (f) => {
    try {
      const e = await getEntry(f, false);
      if (e?.head.cwd) all.push(e);
    } catch {}
  });
  all.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const seen = new Map();
  for (const e of all) {
    const cwd = e.head.cwd;
    const key = process.platform === 'win32' ? cwd.toLowerCase() : cwd;
    if (!seen.has(key)) seen.set(key, { cwd, modified: new Date(e.mtimeMs).toISOString(), count: 0 });
    seen.get(key).count++;
  }
  return [...seen.values()].slice(0, 30);
}

/** 所有会话用过的工作目录（不截断，临时目录清理时用来判断“还有没有会话指着它”） */
export async function sessionCwds(roots) {
  const files = await allFiles(roots);
  const cwds = [];
  await mapLimit(files, 32, async (f) => {
    try {
      const e = await getEntry(f, false);
      if (e?.head.cwd) cwds.push(e.head.cwd);
    } catch {}
  });
  return cwds;
}

export async function findSessionById(id, { roots }) {
  const target = String(id || '').trim();
  if (!target) return null;
  // 先查内存缓存，命中且文件还在就直接返回，避免扫盘
  for (const [file, e] of cache.entries()) {
    if (e?.head?.id !== target) continue;
    try {
      await fs.access(file);
      return file;
    } catch {
      cache.delete(file);
      scheduleSave();
    }
  }
  const files = await allFiles(roots);
  let matched = null;
  await mapLimit(files, 32, async (f) => {
    if (matched) return;
    try {
      const e = await getEntry(f, false);
      if (e?.head?.id === target) matched = f;
    } catch {}
  });
  return matched;
}

export function isInside(file, roots) {
  const f = path.resolve(file);
  return roots.some((r) => {
    const rel = path.relative(r, f);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  });
}
