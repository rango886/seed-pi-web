// 大图（工具返回、用户内联图片等 base64）不随会话消息一起塞进 WebSocket：
// 一个会话里几十张超大图就是几十上百 MB，每次切会话都要序列化、传输、解析，非常卡。
// 下发前把大图换成编号，前端按需通过 /api/blob/:id 加载（浏览器可长期缓存）；
// 从会话 JSONL 读取的历史大图只记文件偏移，不占后端内存，真正浏览到再按区间读取。
// 编辑/重发用户消息时，后端再按编号还原回原始 base64 交给 pi。
import crypto from 'node:crypto';
import fs from 'node:fs/promises';

export const MIN_SIZE = 16 * 1024; // 小图直接带着，省一次请求
const MAX_MEM_BYTES = 192 * 1024 * 1024; // 内存里最多留这么多（解码后的二进制字节），超了先丢最久没用的
const MAX_FILE_REFS = 20_000; // 文件偏移索引非常小（每条 ~100B），留足够多避免历史会话图片失效

const memStore = new Map(); // id -> { mimeType, buffer }，Map 顺序即最近使用顺序
let memTotal = 0;
const fileStore = new Map(); // id -> { file, start, length, mimeType }

function touch(map, key, val) {
  map.delete(key);
  map.set(key, val);
}

export function putMemoryBlob(mimeType, data) {
  const id = crypto.createHash('sha1').update(data).digest('hex');
  const hit = memStore.get(id);
  if (hit) {
    touch(memStore, id, hit);
    return id;
  }
  const buffer = Buffer.from(data, 'base64');
  memStore.set(id, { mimeType: mimeType || '', buffer });
  memTotal += buffer.length;
  for (const [k, v] of memStore) {
    if (memTotal <= MAX_MEM_BYTES || k === id) break;
    memStore.delete(k);
    memTotal -= v.buffer.length;
  }
  return id;
}

/** 记录会话文件里的 base64 图片位置（不把图片读进内存），真正请求时再按区间读 */
export function registerFileBlob({ file, start, length, mimeType = '' }) {
  const id = 'f' + crypto.createHash('sha1').update(`${file}\0${start}\0${length}`).digest('hex');
  const hit = fileStore.get(id);
  if (hit) {
    if (mimeType && !hit.mimeType) hit.mimeType = mimeType;
    touch(fileStore, id, hit);
    return id;
  }
  fileStore.set(id, { file, start, length, mimeType });
  if (fileStore.size > MAX_FILE_REFS) fileStore.delete(fileStore.keys().next().value);
  return id;
}

export function setFileBlobMime(id, mimeType) {
  const hit = fileStore.get(id);
  if (hit && mimeType) hit.mimeType = mimeType;
}

/** 同步读取内存里的 blob（兼容旧调用） */
export function getBlob(id) {
  const b = memStore.get(id);
  if (!b) return null;
  touch(memStore, id, b);
  return b;
}

/** 读取图片二进制（优先内存，其次按记录的字节区间从会话文件读取） */
export async function readBlob(id) {
  const mem = memStore.get(id);
  if (mem) {
    touch(memStore, id, mem);
    return mem;
  }
  const ref = fileStore.get(id);
  if (!ref) return null;
  touch(fileStore, id, ref);
  let fh;
  try {
    fh = await fs.open(ref.file, 'r');
    const buf = Buffer.allocUnsafe(ref.length);
    const { bytesRead } = await fh.read(buf, 0, ref.length, ref.start);
    if (bytesRead !== ref.length) return null;
    return { mimeType: ref.mimeType, buffer: Buffer.from(buf.toString('ascii'), 'base64') };
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}

/** 读取原始 base64 字符串（编辑/重发含图片的用户消息时还原给 pi） */
export async function readBlobBase64(id) {
  const mem = memStore.get(id);
  if (mem) {
    touch(memStore, id, mem);
    return mem.buffer.toString('base64');
  }
  const ref = fileStore.get(id);
  if (!ref) return null;
  touch(fileStore, id, ref);
  let fh;
  try {
    fh = await fs.open(ref.file, 'r');
    const buf = Buffer.allocUnsafe(ref.length);
    const { bytesRead } = await fh.read(buf, 0, ref.length, ref.start);
    if (bytesRead !== ref.length) return null;
    return buf.toString('ascii');
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}

export const isBigImage = (c) => c?.type === 'image' && typeof c.data === 'string' && c.data.length >= MIN_SIZE;

export const isValidImage = (im) =>
  im?.type === 'image' && typeof im.mimeType === 'string' && (typeof im.data === 'string' || typeof im.blob === 'string');

/** 把前端发回的 blob 图片还原成 pi 需要的 base64 data */
export async function resolveBlobImages(images) {
  if (!Array.isArray(images) || !images.length) return images;
  let changed = false;
  const out = await Promise.all(
    images.map(async (im) => {
      if (im?.type === 'image' && typeof im.blob === 'string' && typeof im.data !== 'string') {
        const data = await readBlobBase64(im.blob);
        if (data == null) throw new Error('原消息图片已不可用，请重新打开会话或重新添加图片');
        changed = true;
        return { type: 'image', mimeType: im.mimeType, data };
      }
      return im;
    }),
  );
  return changed ? out : images;
}

function externalizeImageList(list) {
  if (!Array.isArray(list) || !list.some(isBigImage)) return list;
  return list.map((c) => (isBigImage(c) ? { type: 'image', mimeType: c.mimeType, blob: putMemoryBlob(c.mimeType, c.data) } : c));
}

export function externalizeMessage(m) {
  if (!m || typeof m !== 'object' || !Array.isArray(m.content)) return m;
  const next = externalizeImageList(m.content);
  return next === m.content ? m : { ...m, content: next };
}

export function externalizeMessages(list) {
  if (!Array.isArray(list) || !list.length) return list;
  let out = null;
  for (let i = 0; i < list.length; i++) {
    const m = externalizeMessage(list[i]);
    if (m !== list[i]) {
      if (!out) out = list.slice();
      out[i] = m;
    }
  }
  return out || list;
}

function externalizeEntry(e) {
  if (!e || typeof e !== 'object') return e;
  if (e.message) {
    const m = externalizeMessage(e.message);
    return m === e.message ? e : { ...e, message: m };
  }
  if (Array.isArray(e.content)) {
    const c = externalizeImageList(e.content);
    return c === e.content ? e : { ...e, content: c };
  }
  return e;
}

function externalizeEntries(list) {
  if (!Array.isArray(list) || !list.length) return list;
  let out = null;
  for (let i = 0; i < list.length; i++) {
    const e = externalizeEntry(list[i]);
    if (e !== list[i]) {
      if (!out) out = list.slice();
      out[i] = e;
    }
  }
  return out || list;
}

function externalizeRecord(rec) {
  if (!rec || typeof rec !== 'object') return rec;
  let next = rec;
  if (rec.message) {
    const m = externalizeMessage(rec.message);
    if (m !== rec.message) next = { ...next, message: m };
  }
  if (rec.result) {
    const r = externalizeMessage(rec.result);
    if (r !== rec.result) next = { ...next, result: r };
  }
  if (rec.partialResult) {
    const p = externalizeMessage(rec.partialResult);
    if (p !== rec.partialResult) next = { ...next, partialResult: p };
  }
  return next;
}

function externalizePayload(data) {
  if (!data || typeof data !== 'object') return data;
  let next = data;
  if (data.lazy?.messages) {
    const messages = externalizeMessages(data.lazy.messages);
    if (messages !== data.lazy.messages) next = { ...next, lazy: { ...data.lazy, messages } };
  }
  if (data.detached?.messages) {
    const messages = externalizeMessages(data.detached.messages);
    if (messages !== data.detached.messages) next = { ...next, detached: { ...data.detached, messages } };
  }
  if (Array.isArray(data.messages)) {
    const messages = externalizeMessages(data.messages);
    if (messages !== data.messages) next = { ...next, messages };
  }
  if (Array.isArray(data.live)) {
    let live = null;
    for (let i = 0; i < data.live.length; i++) {
      const r = externalizeRecord(data.live[i]);
      if (r !== data.live[i]) {
        if (!live) live = data.live.slice();
        live[i] = r;
      }
    }
    if (live) next = { ...next, live };
  }
  if (data.data && typeof data.data === 'object') {
    const inner = externalizePayload(data.data);
    if (inner !== data.data) next = { ...next, data: inner };
  }
  if (Array.isArray(data.entries)) {
    const entries = externalizeEntries(data.entries);
    if (entries !== data.entries) next = { ...next, entries };
  }
  if (Array.isArray(data.editorImages)) {
    const editorImages = externalizeImageList(data.editorImages);
    if (editorImages !== data.editorImages) next = { ...next, editorImages };
  }
  return next;
}

/**
 * 精准替换 WebSocket 下发消息里的大图（不走 JSON.stringify replacer，保留 V8 快速序列化路径）。
 * 已替换过的历史快照不会重复哈希或拷贝。
 */
export function externalizeBlobs(msg) {
  if (!msg || typeof msg !== 'object') return msg;
  if (msg.t === 'reply' && msg.data) {
    const data = externalizePayload(msg.data);
    return data === msg.data ? msg : { ...msg, data };
  }
  if (msg.t === 'rec' && msg.rec) {
    const rec = externalizeRecord(msg.rec);
    return rec === msg.rec ? msg : { ...msg, rec };
  }
  if (msg.t === 'branch_changed' && msg.snapshot) {
    const snapshot = externalizePayload(msg.snapshot);
    return snapshot === msg.snapshot ? msg : { ...msg, snapshot };
  }
  return msg;
}

/** 兼容保留：JSON.stringify replacer 版本 */
export function blobReplacer(_key, value) {
  if (value && typeof value === 'object' && Array.isArray(value.content) && value.content.some(isBigImage)) {
    return externalizeMessage(value);
  }
  return value;
}
