// 会话全文搜索：按字节偏移增量提取干净纯文本缓存（剥离 system prompt、base64 图片、JSON 字段名与转义），
// 检索时优先调用 ripgrep (rg)，不可用时无缝降级到纯 Node 扫描。
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { HOME_DIR } from './config.js';
import { agentDir } from './sessions.js';

const INDEX_VERSION = 1;
const CHUNK_READ = 4 * 1024 * 1024;
const TEXT_CHUNK_LEN = 2000;
const TEXT_CHUNK_STEP = 1800; // 200 字重叠，避免短语跨块漏搜
const TOOL_OUTPUT_MAX = 32 * 1024;
const BASE64_STRIP_MIN = 4096;
const RG_BATCH = 120;

const TYPE_RE = /^\{"type":"([^"]+)"/;
const ROLE_RE = /"message":\{"role":"([^"]+)"/;
// eslint-disable-next-line no-control-regex
const ANSI_RE = /[\u001b\u009b][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;
const IMAGE_MARKER = Buffer.from('"image"');
const DATA_KEY = Buffer.from('"data"');
const isWs = (b) => b === 32 || b === 9 || b === 13 || b === 10;
const isBase64Byte = (b) =>
  (b >= 65 && b <= 90) || (b >= 97 && b <= 122) || (b >= 48 && b <= 57) || b === 43 || b === 47 || b === 61 || b === 45 || b === 95;

const SUMMARY_KEYS = ['command', 'path', 'file_path', 'filePath', 'file', 'pattern', 'query', 'url', 'name', 'prompt'];

function normFileKey(file) {
  const p = path.resolve(file || '');
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

function hashOf(file) {
  return crypto.createHash('sha1').update(normFileKey(file)).digest('hex');
}

function cleanLine(text) {
  if (!text) return '';
  return String(text).replace(ANSI_RE, '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

function cleanUserText(raw) {
  if (!raw) return '';
  const names = [];
  const rest = String(raw).replace(/<attachments>([\s\S]*?)<\/attachments>/g, (_, body) => {
    for (const m of body.matchAll(/^\[\d+\]\s+\w+:\s+(.+)$/gm)) {
      const name = m[1].trim().split(/[\\/]/).filter(Boolean).pop();
      if (name) names.push(name);
    }
    return ' ';
  });
  const base = cleanLine(rest);
  if (!names.length) return base;
  return base ? `${base} [附件: ${names.join(', ')}]` : `[附件: ${names.join(', ')}]`;
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((c) => c?.type === 'text' && c.text).map((c) => c.text).join('\n');
}

function toolSummary(args) {
  if (!args || typeof args !== 'object') return '';
  for (const k of SUMMARY_KEYS) if (typeof args[k] === 'string' && args[k].trim()) return args[k];
  const first = Object.values(args).find((v) => typeof v === 'string' && v.trim());
  return first || '';
}

function pushChunks(out, entryId, role, toolCallId, text) {
  const s = cleanLine(text);
  if (!s) return;
  const id = String(entryId || '').replace(/[\t\r\n]/g, '');
  const tc = String(toolCallId || '').replace(/[\t\r\n]/g, '');
  if (s.length <= TEXT_CHUNK_LEN) {
    out.push(`${id}\t${role}\t${tc}\t${s}`);
    return;
  }
  for (let i = 0; i < s.length; i += TEXT_CHUNK_STEP) {
    const part = s.slice(i, i + TEXT_CHUNK_LEN);
    if (part) out.push(`${id}\t${role}\t${tc}\t${part}`);
    if (i + TEXT_CHUNK_LEN >= s.length) break;
  }
}

/** 剥离超大 base64 图片字段后再 JSON.parse，避免几十 MB 图片拖垮索引 */
function parseJsonlLineSafe(lineBuf) {
  let start = 0;
  let end = lineBuf.length;
  while (start < end && isWs(lineBuf[start])) start++;
  while (end > start && isWs(lineBuf[end - 1])) end--;
  if (end <= start) return null;

  if (lineBuf.length >= BASE64_STRIP_MIN * 2 && lineBuf.includes(IMAGE_MARKER)) {
    const chunks = [];
    let outPos = start;
    let cursor = start;
    let stripped = false;
    while (cursor < end) {
      const pos = lineBuf.indexOf(DATA_KEY, cursor);
      if (pos < 0 || pos >= end) break;
      cursor = pos + DATA_KEY.length;
      let prev = pos - 1;
      while (prev >= start && isWs(lineBuf[prev])) prev--;
      if (prev < start || (lineBuf[prev] !== 123 && lineBuf[prev] !== 44)) continue;
      let p = cursor;
      while (p < end && isWs(lineBuf[p])) p++;
      if (p >= end || lineBuf[p] !== 58) continue;
      p++;
      while (p < end && isWs(lineBuf[p])) p++;
      if (p >= end || lineBuf[p] !== 34) continue;
      const valStart = p + 1;
      const valEnd = lineBuf.indexOf(34, valStart);
      if (valEnd < 0 || valEnd >= end) break;
      const len = valEnd - valStart;
      if (len < BASE64_STRIP_MIN) {
        cursor = valEnd + 1;
        continue;
      }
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
      chunks.push(lineBuf.subarray(outPos, pos), Buffer.from('"data":""'));
      outPos = valEnd + 1;
      cursor = valEnd + 1;
      stripped = true;
    }
    if (stripped) {
      chunks.push(lineBuf.subarray(outPos, end));
      try {
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {}
    }
  }
  try {
    return JSON.parse(lineBuf.subarray(start, end).toString('utf8'));
  } catch {
    return null;
  }
}

function extractEntry(lineBuf, textLines, toolLines) {
  if (lineBuf.length < 2) return;
  const head = lineBuf.subarray(0, 600).toString('utf8');
  const fastType = TYPE_RE.exec(head)?.[1];
  if (fastType && !['message', 'compaction', 'branch_summary', 'custom_message'].includes(fastType)) return;
  if (fastType === 'message') {
    const fastRole = ROLE_RE.exec(head)?.[1];
    if (fastRole === 'system') return;
  }

  const e = parseJsonlLineSafe(lineBuf);
  if (!e || !e.id) return;

  if (e.type === 'message' && e.message) {
    const m = e.message;
    if (m.role === 'system') return;
    if (m.role === 'user') {
      pushChunks(textLines, e.id, 'user', '', cleanUserText(textOf(m.content)));
    } else if (m.role === 'assistant') {
      const content = m.content;
      const reply = textOf(content);
      if (reply) pushChunks(textLines, e.id, 'assistant', '', reply);
      if (m.stopReason === 'error' && m.errorMessage) {
        pushChunks(textLines, e.id, 'assistant', '', m.errorMessage);
      }
      if (Array.isArray(content)) {
        for (const b of content) {
          if (b?.type === 'toolCall' && b.name) {
            const sum = toolSummary(b.arguments);
            const label = sum ? `${b.name} ${sum.slice(0, 300)}` : b.name;
            pushChunks(textLines, e.id, 'tool', b.id || '', label);
          }
        }
      }
    } else if (m.role === 'bashExecution') {
      if (m.command) pushChunks(textLines, e.id, 'bash', '', m.command);
      if (m.output) pushChunks(toolLines, e.id, 'bash_out', '', String(m.output).slice(0, TOOL_OUTPUT_MAX));
    } else if (m.role === 'toolResult') {
      const out = textOf(m.content);
      if (out) pushChunks(toolLines, e.id, 'tool_out', m.toolCallId || '', out.slice(0, TOOL_OUTPUT_MAX));
    }
  } else if (e.type === 'compaction' && e.summary) {
    pushChunks(textLines, e.id, 'summary', '', e.summary);
  } else if (e.type === 'branch_summary' && e.summary) {
    pushChunks(textLines, e.id, 'summary', '', e.summary);
  } else if (e.type === 'custom_message' && e.display !== false) {
    const t = typeof e.content === 'string' ? e.content : textOf(e.content);
    if (t) pushChunks(textLines, e.id, 'custom', '', t);
  }
}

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

function buildSnippet(text, words, maxLen = 220) {
  const lower = text.toLowerCase();
  let bestPos = -1;
  for (const w of words) {
    const p = lower.indexOf(w);
    if (p >= 0 && (bestPos < 0 || p < bestPos)) bestPos = p;
  }
  if (text.length <= maxLen) return text;
  if (bestPos < 0) return text.slice(0, maxLen) + '…';
  const start = Math.max(0, bestPos - Math.floor(maxLen * 0.35));
  const end = Math.min(text.length, start + maxLen);
  return (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
}

const ROLE_WEIGHT = { user: 5, assistant: 4, bash: 3, summary: 3, custom: 3, tool: 2, bash_out: 1, tool_out: 1 };

function parseIndexLine(line) {
  const t1 = line.indexOf('\t');
  if (t1 < 0) return null;
  const t2 = line.indexOf('\t', t1 + 1);
  if (t2 < 0) return null;
  const t3 = line.indexOf('\t', t2 + 1);
  if (t3 < 0) return null;
  return {
    entryId: line.slice(0, t1),
    role: line.slice(t1 + 1, t2),
    toolCallId: line.slice(t2 + 1, t3),
    text: line.slice(t3 + 1),
  };
}

async function scanSessionCache(paths, words, signal) {
  const foundWords = new Set();
  const matchedEntries = new Set();
  let best = null;
  let bestScore = -1;

  for (const p of paths) {
    if (signal?.aborted) return null;
    let raw;
    try {
      raw = await fs.readFile(p, 'utf8');
    } catch {
      continue;
    }
    let start = 0;
    while (start < raw.length) {
      let nl = raw.indexOf('\n', start);
      if (nl < 0) nl = raw.length;
      const line = raw.slice(start, nl);
      start = nl + 1;
      if (!line) continue;
      const rec = parseIndexLine(line);
      if (!rec || !rec.text) continue;
      const lower = rec.text.toLowerCase();
      let hits = 0;
      for (const w of words) {
        if (lower.includes(w)) {
          hits++;
          foundWords.add(w);
        }
      }
      if (hits > 0) {
        matchedEntries.add(`${rec.entryId}|${rec.role}|${rec.toolCallId}`);
        const score = hits * 100 + (ROLE_WEIGHT[rec.role] || 0);
        if (score > bestScore) {
          bestScore = score;
          best = rec;
        }
      }
    }
  }

  if (foundWords.size < words.length || !best) return null;
  return {
    entryId: best.entryId,
    role: best.role,
    toolCallId: best.toolCallId || null,
    snippet: buildSnippet(best.text, words),
    matchCount: matchedEntries.size,
  };
}

function runRg(bin, args, { signal, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    const child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(val);
    };
    const onAbort = () => {
      try { child.kill(); } catch {}
      finish(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(new Error('rg timed out'));
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', (d) => chunks.push(d));
    child.on('error', (err) => finish(err));
    child.on('close', (code) => {
      // rg exit 0 = matches found, 1 = no matches, 2 = error
      if (code === 0 || code === 1) finish(null, Buffer.concat(chunks).toString('utf8'));
      else finish(new Error(`rg exited with code ${code}`));
    });
  });
}

function probeRgBin(bin) {
  return new Promise((resolve) => {
    const child = spawn(bin, ['--version'], { windowsHide: true, stdio: 'ignore' });
    let done = false;
    const end = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      end(false);
    }, 2000);
    timer.unref?.();
    child.on('error', () => end(false));
    child.on('close', (code) => end(code === 0));
  });
}

export function createSessionSearch({
  indexDir = path.join(HOME_DIR, 'search-index-v1'),
  rgBin = undefined, // undefined = auto detect, null = disable rg (pure Node), string = explicit binary
  getAgentDir = agentDir,
} = {}) {
  const manifestPath = path.join(indexDir, 'manifest.json');
  const manifest = new Map(); // hash -> { file, offset, size, mtimeMs, hasText, hasTools }
  let loaded = false;
  let saveTimer = null;
  let rgResolved = false;
  let resolvedRg = null;
  let rgPromise = null;
  const inflightFile = new Map();

  function ensureLoaded() {
    if (loaded) return;
    loaded = true;
    try {
      const data = JSON.parse(fsSync.readFileSync(manifestPath, 'utf8'));
      if (data?.version === INDEX_VERSION && data.files && typeof data.files === 'object') {
        for (const [k, v] of Object.entries(data.files)) manifest.set(k, v);
      }
    } catch {}
  }

  function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(async () => {
      saveTimer = null;
      try {
        await fs.mkdir(indexDir, { recursive: true });
        await fs.writeFile(manifestPath, JSON.stringify({ version: INDEX_VERSION, files: Object.fromEntries(manifest) }));
      } catch {}
    }, 1000);
    saveTimer.unref?.();
  }

  async function detectRg() {
    if (rgBin === null) return null;
    if (rgResolved) return resolvedRg;
    if (!rgPromise) {
      rgPromise = (async () => {
        const exe = process.platform === 'win32' ? 'rg.exe' : 'rg';
        const candidates = [
          rgBin,
          process.env.SEED_PI_WEB_RG_BIN,
          path.join(getAgentDir(), 'bin', exe),
          'rg',
        ].filter(Boolean);
        for (const c of [...new Set(candidates)]) {
          if (await probeRgBin(c)) {
            resolvedRg = c;
            rgResolved = true;
            return c;
          }
        }
        resolvedRg = null;
        rgResolved = true;
        return null;
      })();
    }
    return rgPromise;
  }

  const textPath = (h) => path.join(indexDir, `${h}.txt`);
  const toolsPath = (h) => path.join(indexDir, `${h}.tools.txt`);

  async function syncOne(file) {
    ensureLoaded();
    const h = hashOf(file);
    if (inflightFile.has(h)) return inflightFile.get(h);
    const p = (async () => {
      let st;
      try {
        st = await fs.stat(file);
      } catch {
        return null;
      }
      let rec = manifest.get(h);
      if (rec && rec.size === st.size && rec.mtimeMs === st.mtimeMs) return rec;
      const reset = !rec || st.size < rec.offset;
      let offset = reset ? 0 : rec.offset;
      let hasText = reset ? false : !!rec.hasText;
      let hasTools = reset ? false : !!rec.hasTools;

      const textLines = [];
      const toolLines = [];
      const fh = await fs.open(file, 'r');
      try {
        let pos = offset;
        let parts = [];
        const buf = Buffer.alloc(Math.min(CHUNK_READ, Math.max(64 * 1024, st.size - pos)));
        while (pos < st.size) {
          const toRead = Math.min(buf.length, st.size - pos);
          const { bytesRead } = await fh.read(buf, 0, toRead, pos);
          if (!bytesRead) break;
          const chunk = buf.subarray(0, bytesRead);
          let start = 0;
          let nl;
          while ((nl = chunk.indexOf(10, start)) !== -1) {
            const piece = chunk.subarray(start, nl);
            const line = parts.length ? Buffer.concat([...parts, piece]) : piece;
            parts = [];
            extractEntry(line, textLines, toolLines);
            start = nl + 1;
            offset = pos + start;
          }
          if (start < bytesRead) parts.push(Buffer.from(chunk.subarray(start)));
          pos += bytesRead;
        }
        if (parts.length && pos === st.size) {
          const tail = Buffer.concat(parts);
          const beforeText = textLines.length;
          const beforeTools = toolLines.length;
          extractEntry(tail, textLines, toolLines);
          if (textLines.length > beforeText || toolLines.length > beforeTools || parseJsonlLineSafe(tail)) {
            offset = st.size;
          }
        }
      } finally {
        await fh.close().catch(() => {});
      }

      await fs.mkdir(indexDir, { recursive: true });
      if (reset) {
        if (textLines.length) {
          await fs.writeFile(textPath(h), textLines.join('\n') + '\n', 'utf8');
          hasText = true;
        } else {
          await fs.rm(textPath(h), { force: true }).catch(() => {});
          hasText = false;
        }
        if (toolLines.length) {
          await fs.writeFile(toolsPath(h), toolLines.join('\n') + '\n', 'utf8');
          hasTools = true;
        } else {
          await fs.rm(toolsPath(h), { force: true }).catch(() => {});
          hasTools = false;
        }
      } else {
        if (textLines.length) {
          await fs.appendFile(textPath(h), textLines.join('\n') + '\n', 'utf8');
          hasText = true;
        }
        if (toolLines.length) {
          await fs.appendFile(toolsPath(h), toolLines.join('\n') + '\n', 'utf8');
          hasTools = true;
        }
      }

      rec = { file, offset, size: st.size, mtimeMs: st.mtimeMs, hasText, hasTools };
      manifest.set(h, rec);
      scheduleSave();
      return rec;
    })().finally(() => inflightFile.delete(h));
    inflightFile.set(h, p);
    return p;
  }

  async function syncFiles(files, signal) {
    ensureLoaded();
    await mapLimit(files, 4, async (f) => {
      if (signal?.aborted) return;
      await syncOne(f).catch(() => {});
    });
  }

  async function removeFile(file) {
    ensureLoaded();
    const h = hashOf(file);
    manifest.delete(h);
    await Promise.all([
      fs.rm(textPath(h), { force: true }).catch(() => {}),
      fs.rm(toolsPath(h), { force: true }).catch(() => {}),
    ]);
    scheduleSave();
  }

  function cachePathsFor(h, includeTools) {
    const rec = manifest.get(h);
    if (!rec) return [];
    const out = [];
    if (rec.hasText) out.push(textPath(h));
    if (includeTools && rec.hasTools) out.push(toolsPath(h));
    return out;
  }

  async function rgCandidateHashes(bin, words, allowedHashes, includeTools, signal) {
    // 选最长的关键词作为第一轮过滤（区分度最高）
    const ordered = [...words].sort((a, b) => b.length - a.length);
    const first = ordered[0];
    const hashFromFile = (p) => {
      const name = path.basename(p.trim());
      if (name.endsWith('.tools.txt')) return name.slice(0, -'.tools.txt'.length);
      if (name.endsWith('.txt')) return name.slice(0, -'.txt'.length);
      return '';
    };

    const baseArgs = ['-F', '-i', '-l', '--no-config', '--no-ignore', '--hidden'];
    const globs = includeTools ? ['--glob', '*.txt'] : ['--glob', '*.txt', '--glob', '!*.tools.txt'];
    const raw1 = await runRg(bin, [...baseArgs, ...globs, '--', first, indexDir], { signal });
    let candidates = new Set();
    for (const line of raw1.split(/\r?\n/)) {
      const h = hashFromFile(line);
      if (h && allowedHashes.has(h)) candidates.add(h);
    }

    for (let i = 1; i < ordered.length && candidates.size > 0; i++) {
      const word = ordered[i];
      const files = [];
      for (const h of candidates) files.push(...cachePathsFor(h, includeTools));
      if (!files.length) return new Set();
      const next = new Set();
      for (let j = 0; j < files.length; j += RG_BATCH) {
        const batch = files.slice(j, j + RG_BATCH);
        const raw = await runRg(bin, [...baseArgs, '--', word, ...batch], { signal });
        for (const line of raw.split(/\r?\n/)) {
          const h = hashFromFile(line);
          if (h && candidates.has(h)) next.add(h);
        }
      }
      candidates = next;
    }
    return candidates;
  }

  async function searchSessions({ query, sessions, includeTools = false, limit = 40, signal } = {}) {
    const words = [...new Set(String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean))];
    if (!words.length || !sessions?.length) {
      const bin = await detectRg();
      return { engine: bin ? 'rg' : 'node', query: String(query || '').trim(), results: [] };
    }

    await syncFiles(sessions.map((s) => s.file), signal);
    if (signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });

    const byHash = new Map();
    const sorted = [...sessions].sort((a, b) => (Date.parse(b.modified) || 0) - (Date.parse(a.modified) || 0));
    for (const s of sorted) byHash.set(hashOf(s.file), s);

    const bin = await detectRg();
    let engine = 'node';
    let orderedHashes = [...byHash.keys()];

    if (bin && orderedHashes.length) {
      try {
        const hits = await rgCandidateHashes(bin, words, new Set(orderedHashes), includeTools, signal);
        orderedHashes = orderedHashes.filter((h) => hits.has(h));
        engine = 'rg';
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        // rg 失败时自动回退纯 Node，保证搜索可用
        engine = 'node';
      }
    }

    const results = [];
    for (const h of orderedHashes) {
      if (signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
      if (results.length >= limit) break;
      const paths = cachePathsFor(h, includeTools);
      if (!paths.length) continue;
      const hit = await scanSessionCache(paths, words, signal);
      if (!hit) continue;
      const s = byHash.get(h);
      results.push({
        file: s.file,
        cwd: s.cwd,
        title: s.title,
        modified: s.modified,
        starred: !!s.starred,
        archived: !!s.archived,
        messages: s.messages,
        ...hit,
      });
    }

    return { engine, query: String(query || '').trim(), results };
  }

  return { searchSessions, syncFiles, removeFile, detectRg, indexDir };
}
