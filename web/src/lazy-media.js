// 对话图片 / 附件缩略图异步懒加载：
// 1. 切换会话时先开“正文优先”闸门（两帧 rAF，确保正文先排版、滚到底并完成首帧绘制，再开始拉图）
// 2. 用 IntersectionObserver 只加载视口及邻近 240px 内的图（避免浏览器默认 2500px 提前拉几十张大图）
// 3. 限制同时加载数（最多 4 张），滚出视口尚未开始的自动出队，避免图片解码阻塞主线程
export const BLANK_IMG = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

const MAX_CONCURRENT = 4;
const LOAD_TIMEOUT_MS = 30_000;
const MAX_LOADED_CACHE = 2000;
const INLINE_THRESHOLD = 16 * 1024;

const loadedUrls = new Set();
const intersecting = new WeakSet();
const observed = new WeakSet();
const cleanups = new WeakMap();
const queue = [];

let activeCount = 0;
let gateOpen = true;
let gateSeq = 0;
let gateRaf1 = 0;
let gateRaf2 = 0;
let gateTimer = null;
let io = null;
let mo = null;

function rememberLoaded(url) {
  loadedUrls.delete(url);
  loadedUrls.add(url);
  if (loadedUrls.size > MAX_LOADED_CACHE) loadedUrls.delete(loadedUrls.values().next().value);
}

export function isImmediateImageUrl(url) {
  return !url || (url.startsWith('data:') && url.length < INLINE_THRESHOLD);
}

function getObserver() {
  if (io || typeof IntersectionObserver === 'undefined') return io;
  io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const el = entry.target;
        if (entry.isIntersecting) {
          intersecting.add(el);
          enqueue(el);
        } else {
          intersecting.delete(el);
          removeFromQueue(el);
        }
      }
      pumpQueue();
    },
    { root: null, rootMargin: '240px 0px', threshold: 0.01 },
  );
  return io;
}

function removeFromQueue(el) {
  const i = queue.indexOf(el);
  if (i >= 0) queue.splice(i, 1);
}

function enqueue(el) {
  if (!el || !el.dataset?.lazySrc) return;
  const st = el.dataset.lazyState;
  if (st === 'loading' || st === 'loaded' || st === 'error') return;
  if (queue.includes(el)) return;
  queue.push(el);
}

function startLoad(el, countSlot) {
  const url = el.dataset.lazySrc;
  if (!url || !el.isConnected) return false;
  el.dataset.lazyState = 'loading';
  if (countSlot) activeCount++;

  let settled = false;
  let timer = null;
  const finish = (ok) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    el.removeEventListener('load', onLoad);
    el.removeEventListener('error', onError);
    cleanups.delete(el);
    if (countSlot) activeCount = Math.max(0, activeCount - 1);
    if (el.dataset.lazySrc === url) {
      el.classList.remove('lazy-pending');
      if (ok) {
        rememberLoaded(url);
        el.classList.add('lazy-loaded');
        el.dataset.lazyState = 'loaded';
      } else {
        el.classList.add('lazy-error');
        el.dataset.lazyState = 'error';
      }
    }
    pumpQueue();
  };
  const onLoad = () => finish(true);
  const onError = () => finish(false);
  el.addEventListener('load', onLoad, { once: true });
  el.addEventListener('error', onError, { once: true });
  timer = setTimeout(() => finish(false), LOAD_TIMEOUT_MS);
  cleanups.set(el, () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    el.removeEventListener('load', onLoad);
    el.removeEventListener('error', onError);
    if (countSlot) activeCount = Math.max(0, activeCount - 1);
  });

  el.setAttribute('src', url);
  // 浏览器内存缓存已同步完成时，立即收尾避免错过 load
  if (el.complete && el.naturalWidth > 0) finish(true);
  return true;
}

function pumpQueue() {
  if (!gateOpen) return;
  // 已在浏览器缓存里见过的图不占并发槽，但依然等正文首帧后再挂出
  for (let i = queue.length - 1; i >= 0; i--) {
    const el = queue[i];
    if (!el.isConnected || !el.dataset?.lazySrc) {
      queue.splice(i, 1);
      continue;
    }
    if (loadedUrls.has(el.dataset.lazySrc)) {
      queue.splice(i, 1);
      startLoad(el, false);
    }
  }
  while (activeCount < MAX_CONCURRENT && queue.length > 0) {
    const el = queue.shift();
    if (!el || !el.isConnected || !el.dataset?.lazySrc) continue;
    if (el.dataset.lazyState && el.dataset.lazyState !== 'pending') continue;
    startLoad(el, true);
  }
}

function openGate() {
  gateOpen = true;
  if (typeof document !== 'undefined') {
    for (const el of document.querySelectorAll('img[data-lazy-src]')) {
      if (el.dataset.lazyState === 'pending' && (intersecting.has(el) || !io)) enqueue(el);
    }
  }
  pumpQueue();
}

/** 切换会话时调用：先放正文排版、滚到底并完成首帧绘制，再异步拉取可见图片 */
export function deferChatMedia() {
  gateSeq++;
  const seq = gateSeq;
  gateOpen = false;
  queue.length = 0;
  if (typeof cancelAnimationFrame === 'function') {
    if (gateRaf1) cancelAnimationFrame(gateRaf1);
    if (gateRaf2) cancelAnimationFrame(gateRaf2);
  }
  clearTimeout(gateTimer);
  gateRaf1 = 0;
  gateRaf2 = 0;

  const release = () => {
    if (seq !== gateSeq) return;
    clearTimeout(gateTimer);
    gateTimer = null;
    gateRaf1 = 0;
    gateRaf2 = 0;
    openGate();
  };

  if (typeof requestAnimationFrame === 'function') {
    gateRaf1 = requestAnimationFrame(() => {
      if (seq !== gateSeq) return;
      gateRaf2 = requestAnimationFrame(release);
    });
    // 后台标签页 rAF 会暂停，用短定时器兜底
    gateTimer = setTimeout(release, 120);
  } else {
    gateTimer = setTimeout(release, 0);
  }
}

export function observeLazyImg(el) {
  if (!el || el.nodeType !== 1 || !el.dataset?.lazySrc) return;
  const st = el.dataset.lazyState;
  if (st === 'loading' || st === 'loaded' || st === 'error') return;
  el.dataset.lazyState = 'pending';
  el.classList.add('lazy-img', 'lazy-pending');
  const observer = getObserver();
  if (observer) {
    if (!observed.has(el)) {
      observed.add(el);
      observer.observe(el);
    }
    if (intersecting.has(el)) {
      enqueue(el);
      pumpQueue();
    }
  } else {
    enqueue(el);
    pumpQueue();
  }
}

export function unobserveLazyImg(el) {
  if (!el) return;
  cleanups.get(el)?.();
  cleanups.delete(el);
  removeFromQueue(el);
  intersecting.delete(el);
  if (io && observed.has(el)) {
    io.unobserve(el);
    observed.delete(el);
  }
}

function applyLazyDirective(el, url) {
  const target = url || '';
  if (target === el.dataset.lazySrc && el.dataset.lazyState) return;
  unobserveLazyImg(el);
  el.classList.remove('lazy-loaded', 'lazy-error');
  if (isImmediateImageUrl(target)) {
    delete el.dataset.lazySrc;
    delete el.dataset.lazyState;
    el.classList.remove('lazy-img', 'lazy-pending');
    if (target) el.setAttribute('src', target);
    else el.removeAttribute('src');
    return;
  }
  el.dataset.lazySrc = target;
  el.dataset.lazyState = 'pending';
  el.classList.add('lazy-img', 'lazy-pending');
  el.setAttribute('src', BLANK_IMG);
  observeLazyImg(el);
}

/** Vue 指令：把真实图片地址放到 data-lazy-src，等正文先渲染并进入视口附近再异步加载 */
export const vLazySrc = {
  mounted(el, binding) {
    applyLazyDirective(el, binding.value);
  },
  updated(el, binding) {
    if (binding.value !== binding.oldValue) applyLazyDirective(el, binding.value);
  },
  beforeUnmount(el) {
    unobserveLazyImg(el);
  },
};

function scanLazy(root) {
  if (!root || root.nodeType !== 1) return;
  if (root.localName === 'img' && root.hasAttribute('data-lazy-src')) {
    observeLazyImg(root);
    return;
  }
  if (!root.querySelectorAll) return;
  for (const img of root.querySelectorAll('img[data-lazy-src]')) observeLazyImg(img);
}

function cleanupRemoved(root) {
  if (!root || root.nodeType !== 1) return;
  if (root.localName === 'img' && root.hasAttribute('data-lazy-src')) {
    unobserveLazyImg(root);
    return;
  }
  if (!root.querySelectorAll) return;
  for (const img of root.querySelectorAll('img[data-lazy-src]')) unobserveLazyImg(img);
}

export function startLazyMediaBinder() {
  if (typeof document === 'undefined' || !document.body || mo) return;
  scanLazy(document.body);
  mo = new MutationObserver((records) => {
    for (const r of records) {
      for (const n of r.removedNodes) cleanupRemoved(n);
      for (const n of r.addedNodes) scanLazy(n);
    }
  });
  mo.observe(document.body, { childList: true, subtree: true });
}
