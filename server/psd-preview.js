// PSD 后端渲染预览服务：
// - 只读 26 字节头就能返回尺寸，不下载整份百 MB 文件
// - 实际解码/缩放/PNG 编码在独立 Worker 线程执行，不阻塞 WebSocket 和 HTTP
// - 结果落盘缓存（按 路径+大小+修改时间+尺寸上限 哈希），切会话 / 刷新直接命中缓存
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

const WORKER_URL = new URL('./psd-worker.js', import.meta.url);
const CACHE_DIR = path.join(os.tmpdir(), 'seed-pi-web-psd-cache-v1');
const MAX_MEM_ENTRIES = 128;
const MAX_DISK_BYTES = 160 * 1024 * 1024;
const WORKER_IDLE_MS = 60_000;

const memCache = new Map(); // key -> { file, meta }
const inflight = new Map(); // key -> Promise<{ file, meta }>

let worker = null;
let workerIdleTimer = null;
let jobSeq = 0;
const pendingJobs = new Map();

function resetWorkerIdle() {
  clearTimeout(workerIdleTimer);
  if (!worker || pendingJobs.size > 0) return;
  worker.unref?.();
  workerIdleTimer = setTimeout(() => {
    if (worker && pendingJobs.size === 0) {
      const w = worker;
      worker = null;
      w.terminate().catch(() => {});
    }
  }, WORKER_IDLE_MS);
  workerIdleTimer.unref?.();
}

function getWorker() {
  if (worker) return worker;
  const w = new Worker(WORKER_URL);
  w.on('message', (msg) => {
    const job = pendingJobs.get(msg.id);
    if (!job) return;
    pendingJobs.delete(msg.id);
    if (msg.ok) job.resolve({ ...msg.result, buffer: Buffer.from(msg.result.buffer) });
    else job.reject(new Error(msg.error || 'PSD 预览生成失败'));
    resetWorkerIdle();
  });
  const failAll = (err) => {
    if (worker === w) worker = null;
    clearTimeout(workerIdleTimer);
    for (const job of pendingJobs.values()) job.reject(err);
    pendingJobs.clear();
  };
  w.on('error', (err) => failAll(err));
  w.on('exit', (code) => {
    if (pendingJobs.size) failAll(new Error(`PSD 渲染线程异常退出（${code}）`));
    else if (worker === w) worker = null;
  });
  w.unref?.();
  worker = w;
  return w;
}

function runWorkerRender(file, opts) {
  return new Promise((resolve, reject) => {
    clearTimeout(workerIdleTimer);
    const id = ++jobSeq;
    pendingJobs.set(id, { resolve, reject });
    const w = getWorker();
    w.ref?.();
    w.postMessage({ id, file, ...opts });
  });
}

let pruning = false;
async function pruneDiskCache() {
  if (pruning) return;
  pruning = true;
  try {
    const names = await fs.readdir(CACHE_DIR).catch(() => []);
    const entries = [];
    let total = 0;
    for (const name of names) {
      if (!name.endsWith('.png') && !name.endsWith('.jpg')) continue;
      const full = path.join(CACHE_DIR, name);
      const st = await fs.stat(full).catch(() => null);
      if (!st) continue;
      total += st.size;
      entries.push({ full, base: full.replace(/\.(png|jpg)$/, ''), size: st.size, mtimeMs: st.mtimeMs });
    }
    if (total <= MAX_DISK_BYTES) return;
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const e of entries) {
      if (total <= MAX_DISK_BYTES * 0.75) break;
      await fs.unlink(e.full).catch(() => {});
      await fs.unlink(`${e.base}.json`).catch(() => {});
      total -= e.size;
    }
  } finally {
    pruning = false;
  }
}

function touchMem(key, entry) {
  memCache.delete(key);
  memCache.set(key, entry);
  if (memCache.size > MAX_MEM_ENTRIES) memCache.delete(memCache.keys().next().value);
}

/** 仅读 26 字节 PSD/PSB 文件头拿到原始宽高（不读图层，耗时 < 1ms） */
export async function readPsdDimensions(file) {
  let fh;
  try {
    fh = await fs.open(file, 'r');
    const buf = Buffer.allocUnsafe(26);
    const { bytesRead } = await fh.read(buf, 0, 26, 0);
    if (bytesRead < 26 || buf.toString('ascii', 0, 4) !== '8BPS') return null;
    const version = buf.readUInt16BE(4);
    if (version !== 1 && version !== 2) return null;
    const height = buf.readUInt32BE(14);
    const width = buf.readUInt32BE(18);
    if (!width || !height) return null;
    return { width, height };
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}

/** 生成或复用已缓存的 PSD 预览图，返回 { cacheFile, meta: { width, height, contentType, size, mtimeMs } } */
export async function getPsdPreview(file, { maxDim = 4096, maxPixels = 4_000_000 } = {}) {
  const resolved = path.resolve(file);
  const st = await fs.stat(resolved);
  if (st.isDirectory()) throw new Error('这是一个目录');

  const clampedMaxDim = Math.max(64, Math.min(4096, Math.round(Number(maxDim) || 4096)));
  const clampedMaxPixels = Math.max(64 * 64, Math.min(16_000_000, Math.round(Number(maxPixels) || 4_000_000)));
  const key = crypto
    .createHash('sha1')
    .update(`${resolved}\0${st.size}\0${st.mtimeMs}\0${clampedMaxDim}\0${clampedMaxPixels}`)
    .digest('hex');

  const mem = memCache.get(key);
  if (mem) {
    if (await fs.access(mem.cacheFile).then(() => true, () => false)) {
      touchMem(key, mem);
      return mem;
    }
    memCache.delete(key);
  }

  if (inflight.has(key)) return inflight.get(key);

  const p = (async () => {
    await fs.mkdir(CACHE_DIR, { recursive: true });
    const metaPath = path.join(CACHE_DIR, `${key}.json`);
    try {
      const saved = JSON.parse(await fs.readFile(metaPath, 'utf8'));
      const ext = saved.contentType === 'image/jpeg' ? 'jpg' : 'png';
      const cacheFile = path.join(CACHE_DIR, `${key}.${ext}`);
      await fs.access(cacheFile);
      const entry = { cacheFile, meta: { ...saved, size: st.size, mtimeMs: st.mtimeMs } };
      touchMem(key, entry);
      return entry;
    } catch {}

    const rendered = await runWorkerRender(resolved, { maxDim: clampedMaxDim, maxPixels: clampedMaxPixels });
    const ext = rendered.contentType === 'image/jpeg' ? 'jpg' : 'png';
    const cacheFile = path.join(CACHE_DIR, `${key}.${ext}`);
    const tmpFile = `${cacheFile}.${process.pid}.${Date.now()}.tmp`;
    const meta = {
      width: rendered.width,
      height: rendered.height,
      previewWidth: rendered.previewWidth,
      previewHeight: rendered.previewHeight,
      contentType: rendered.contentType,
      strategy: rendered.strategy,
      size: st.size,
      mtimeMs: st.mtimeMs,
    };
    await fs.writeFile(tmpFile, rendered.buffer);
    await fs.rename(tmpFile, cacheFile);
    await fs.writeFile(metaPath, JSON.stringify(meta));
    const entry = { cacheFile, meta };
    touchMem(key, entry);
    pruneDiskCache().catch(() => {});
    return entry;
  })().finally(() => inflight.delete(key));

  inflight.set(key, p);
  return p;
}
