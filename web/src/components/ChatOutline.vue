<script setup>
// 对话右侧的快速跳转悬浮窗：参考 pi 导出 HTML 的侧栏过滤方式，支持「无工具 / 用户问题 / 全部」（默认「无工具」），
// 平时收成一列淡淡的短横线，鼠标移入展开（支持会话内搜索与图钉固定），点击精准滚动并高亮对应条目。
import { computed, ref, watch, onUnmounted, nextTick } from 'vue';
import { S, setRouteAnchor, buildShareUrl, toast } from '../store.js';
import { textOf, splitAttachments } from '../util.js';
import Icon from './Icon.vue';

const props = defineProps({ scroller: Object, ensureVisible: Function });
const emit = defineEmits(['jump']);

const STORAGE_KEY = 'seed-pi-web-outline-filter';
const VALID_FILTERS = new Set(['no-tools', 'user', 'all']);
const PREVIEW = 260;
const TITLE_MAX = 800;
const MAX_RAIL_TICKS = 60;
const SUMMARY_KEYS = ['command', 'path', 'file_path', 'filePath', 'file', 'pattern', 'query', 'url', 'name', 'prompt'];
// eslint-disable-next-line no-control-regex
const ANSI_RE = /[\u001b\u009b][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;

function readSavedFilter() {
  try {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
    return VALID_FILTERS.has(v) ? v : 'no-tools';
  } catch {
    return 'no-tools';
  }
}

const filterMode = ref(readSavedFilter()); // 'no-tools' | 'user' | 'all'
const searchQuery = ref('');
const hovered = ref(false);
const pinned = ref(false);
const inputFocused = ref(false);
const searchInputEl = ref(null);
const listEl = ref(null);
let closeTimer = null;

const filters = [
  { value: 'user', label: '用户问题', title: '仅显示用户提问' },
  { value: 'no-tools', label: '无工具', title: '显示用户问题、助手正文与其他消息（隐藏工具调用）' },
  { value: 'all', label: '全部', title: '显示全部消息与工具调用' },
];

const open = computed(() => pinned.value || hovered.value || inputFocused.value);

function setFilter(mode) {
  if (!VALID_FILTERS.has(mode)) return;
  filterMode.value = mode;
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, mode);
  } catch {}
}

function cleanText(s) {
  return String(s || '').replace(ANSI_RE, '').replace(/\s+/g, ' ').trim();
}

function clip(t) {
  return {
    text: t.length > PREVIEW ? t.slice(0, PREVIEW) + '…' : t,
    title: t.length > 28 ? (t.length > TITLE_MAX ? t.slice(0, TITLE_MAX) + '…' : t) : null,
  };
}

function summarizeTool(call, exec) {
  const args = (call.arguments && Object.keys(call.arguments).length ? call.arguments : exec?.args) || {};
  let sum = '';
  for (const k of SUMMARY_KEYS) {
    if (typeof args[k] === 'string' && args[k].trim()) {
      sum = args[k];
      break;
    }
  }
  if (!sum) sum = Object.values(args).find((v) => typeof v === 'string' && v.trim()) || '';
  if (!sum && call._raw) sum = call._raw.slice(-120);
  const firstLine = cleanText(sum.split('\n')[0]);
  return firstLine || '(无参数)';
}

function fmtTokensShort(n) {
  if (n == null) return '-';
  if (n < 1000) return String(n);
  if (n < 1e6) return (n / 1000).toFixed(n < 10000 ? 1 : 0) + 'k';
  return (n / 1e6).toFixed(2).replace(/\.?0+$/, '') + 'M';
}

// 全部可见条目：用户消息 + 有正文(或出错/中断)的助手消息 + 每次工具调用 + shell/压缩/分支摘要/自定义消息
// 跳过纯调工具、无正文的中间 assistant 消息（与 pi 导出 HTML 保持一致）
const allItems = computed(() => {
  const out = [];
  const tools = S.tools || {};
  let userIndex = 0;

  for (const m of S.messages || []) {
    if (!m) continue;
    const msgKey = String(m._k ?? '');
    const msgId = `msg:${msgKey}`;
    const entryId = m._entryId || null;

    if (m.role === 'user') {
      userIndex++;
      const { text, attachments } = splitAttachments(textOf(m.content));
      let t = cleanText(text);
      const pics = Array.isArray(m.content) ? m.content.filter((c) => c?.type === 'image').length : 0;
      if (!t) t = attachments.length ? `[${attachments.length} 个附件]` : pics ? `[${pics} 张图片]` : '[空消息]';
      out.push({
        id: msgId,
        k: msgKey,
        msgKey,
        entryId,
        kind: 'user',
        roleLabel: '用户',
        userNo: userIndex,
        ...clip(t),
      });
    } else if (m.role === 'assistant') {
      const blocks = Array.isArray(m.content) ? m.content.filter(Boolean) : [];
      const replyText = cleanText(textOf(m.content));
      const isErr = m.stopReason === 'error';
      const isErrOrAbort = !!(m.stopReason && m.stopReason !== 'stop' && m.stopReason !== 'toolUse' && m.stopReason !== 'pending');
      if (replyText || isErrOrAbort) {
        const display = replyText
          || (m.stopReason === 'aborted' ? '(已中断)' : isErr ? cleanText(m.errorMessage) || '(出错)' : '(达到输出长度上限)');
        out.push({
          id: msgId,
          k: msgKey,
          msgKey,
          entryId,
          kind: 'assistant',
          roleLabel: '助手',
          isError: isErr,
          ...clip(display),
        });
      }
      for (const b of blocks) {
        if (b.type !== 'toolCall') continue;
        const exec = b.id ? tools[b.id] : null;
        const sum = summarizeTool(b, exec);
        const toolId = b.id ? `tool:${b.id}` : msgId;
        out.push({
          id: toolId,
          k: msgKey,
          msgKey,
          entryId,
          toolCallId: b.id || null,
          kind: 'tool',
          roleLabel: b.name || 'tool',
          isError: exec?.status === 'error',
          ...clip(sum),
        });
      }
    } else if (m.role === 'bashExecution') {
      const cmd = cleanText(m.command) || '(空命令)';
      out.push({
        id: msgId,
        k: msgKey,
        msgKey,
        entryId,
        kind: 'bash',
        roleLabel: 'shell',
        isError: m.exitCode != null && m.exitCode !== 0,
        ...clip(cmd),
      });
    } else if (m.role === 'compactionSummary') {
      out.push({
        id: msgId,
        k: msgKey,
        msgKey,
        entryId,
        kind: 'system',
        roleLabel: '压缩',
        ...clip(`上下文已压缩 · 之前 ${fmtTokensShort(m.tokensBefore)} tokens`),
      });
    } else if (m.role === 'branchSummary') {
      const t = cleanText(m.summary) || '分支摘要';
      out.push({
        id: msgId,
        k: msgKey,
        msgKey,
        entryId,
        kind: 'system',
        roleLabel: '分支',
        ...clip(t),
      });
    } else if (m.role === 'custom' && m.display !== false) {
      const raw = typeof m.content === 'string' ? m.content : textOf(m.content);
      const t = cleanText(raw) || m.customType || '消息';
      out.push({
        id: msgId,
        k: msgKey,
        msgKey,
        entryId,
        kind: 'system',
        roleLabel: m.customType || '消息',
        ...clip(t),
      });
    }
  }
  return out;
});

const items = computed(() => {
  const mode = filterMode.value;
  const tokens = searchQuery.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return allItems.value.filter((it) => {
    if (mode === 'user' && it.kind !== 'user') return false;
    if (mode === 'no-tools' && it.kind === 'tool') return false;
    if (tokens.length) {
      const hay = `${it.roleLabel} ${it.text}`.toLowerCase();
      if (!tokens.every((t) => hay.includes(t))) return false;
    }
    return true;
  });
});

const totalCount = computed(() => allItems.value.length);
const n = computed(() => items.value.length);

// 轨道短横线：最多画 60 条，避免“全部”模式下上百次工具调用糊成一根实线，同时始终保留当前激活位置
const active = ref(null);
const railItems = computed(() => {
  const list = items.value;
  if (list.length <= MAX_RAIL_TICKS) return list;
  const step = (list.length - 1) / (MAX_RAIL_TICKS - 1);
  const picked = [];
  const seen = new Set();
  for (let i = 0; i < MAX_RAIL_TICKS; i++) {
    const idx = Math.round(i * step);
    if (!seen.has(idx)) {
      seen.add(idx);
      picked.push({ item: list[idx], idx });
    }
  }
  const activeIdx = list.findIndex((it) => it.id === active.value);
  if (activeIdx >= 0 && !seen.has(activeIdx)) {
    let nearest = 0;
    let bestDist = Infinity;
    for (let i = 0; i < picked.length; i++) {
      const d = Math.abs(picked[i].idx - activeIdx);
      if (d < bestDist) {
        bestDist = d;
        nearest = i;
      }
    }
    picked[nearest] = { item: list[activeIdx], idx: activeIdx };
  }
  return picked.map((p) => p.item);
});

const tickTop = (i) => (railItems.value.length <= 1 ? 50 : (i / (railItems.value.length - 1)) * 100) + '%';

// ---------- 当前读到哪一条 ----------
let raf = 0;
function update() {
  raf = 0;
  const sc = props.scroller;
  const visible = items.value;
  if (!sc || !visible.length) {
    active.value = null;
    return;
  }
  const visibleSet = new Set(visible.map((it) => it.id));
  const line = sc.getBoundingClientRect().top + sc.clientHeight * 0.3;
  const nodes = sc.querySelectorAll?.('[data-outline-id]') || [];
  let cur = null;
  let firstMatched = null;
  for (const el of nodes) {
    const id = el.dataset?.outlineId;
    if (!id || !visibleSet.has(id)) continue;
    if (!firstMatched) firstMatched = id;
    if (el.getBoundingClientRect().top > line) break;
    cur = id;
  }
  active.value = cur ?? firstMatched ?? visible[0]?.id ?? null;
}

const schedule = () => raf || (raf = requestAnimationFrame(update));
watch(
  () => props.scroller,
  (el, old) => {
    old?.removeEventListener('scroll', schedule);
    el?.addEventListener('scroll', schedule, { passive: true });
    schedule();
  },
  { immediate: true },
);
watch(() => [S.messages, filterMode.value, searchQuery.value, n.value], () => nextTick(schedule));
onUnmounted(() => {
  props.scroller?.removeEventListener('scroll', schedule);
  cancelAnimationFrame(raf);
  clearTimeout(closeTimer);
});

// ---------- 跳转 ----------
function scrollToEl(sc, el) {
  emit('jump'); // 让对话别再“贴着底部”，不然内容一变高又被拽回底部
  const target = () => el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop - 12;
  if (Math.abs(target() - sc.scrollTop) > sc.clientHeight * 1.5) {
    const dir = target() > sc.scrollTop ? 1 : -1;
    sc.scrollTop = target() - dir * sc.clientHeight * 0.4;
  }
  sc.scrollTo({ top: target(), behavior: 'smooth' });
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
  clearTimeout(el._flashT);
  el._flashT = setTimeout(() => el.classList.remove('flash'), 1600);
}

function findTarget(sc, item) {
  if (typeof item === 'string') {
    const byId = sc.querySelector?.(`[data-outline-id="${CSS.escape(item)}"]`);
    if (byId) return item.startsWith('tool:') ? byId : (byId.closest?.('.mw') || byId);
    const byMsg = sc.querySelector?.(`.msg[data-msg="${CSS.escape(item)}"]`);
    return byMsg?.closest?.('.mw') || byMsg || null;
  }
  if (item.kind === 'tool' && item.id) {
    const toolEl = sc.querySelector?.(`[data-outline-id="${CSS.escape(item.id)}"]`);
    if (toolEl) return toolEl;
  }
  const byId = item.id ? sc.querySelector?.(`[data-outline-id="${CSS.escape(item.id)}"]`) : null;
  if (byId) return byId.closest?.('.mw') || byId;
  const byMsg = item.msgKey ? sc.querySelector?.(`.msg[data-msg="${CSS.escape(item.msgKey)}"]`) : null;
  return byMsg?.closest?.('.mw') || byMsg || null;
}

function anchorOf(item) {
  if (!item || typeof item === 'string') return null;
  if (item.kind === 'tool' && item.toolCallId) return { toolCallId: item.toolCallId };
  if (item.entryId) return { entryId: item.entryId };
  return null;
}

async function jump(item) {
  const sc = props.scroller;
  if (!sc || !item) return;
  const msgKey = typeof item === 'string' ? item : item.msgKey;
  let el = findTarget(sc, item);
  if (!el && props.ensureVisible && msgKey) {
    await props.ensureVisible(msgKey);
    el = findTarget(sc, item);
  }
  if (!el) return;
  if (typeof item !== 'string' && item.id) active.value = item.id;
  const anchor = anchorOf(item);
  if (anchor) setRouteAnchor?.(anchor, { push: false });
  scrollToEl(sc, el);
}

function copyLink(item) {
  const anchor = anchorOf(item);
  if (!anchor || !buildShareUrl) return;
  setRouteAnchor?.(anchor, { push: false });
  const url = buildShareUrl(anchor);
  navigator.clipboard?.writeText(url).then(() => toast?.('已复制链接', 'success', 1500)).catch(() => toast?.('复制失败', 'error'));
}

function scrollActiveIntoView() {
  nextTick(() => {
    const box = listEl.value;
    const on = box?.querySelector('.on');
    if (!box || !on) return;
    if (on.offsetTop < box.scrollTop || on.offsetTop + on.offsetHeight > box.scrollTop + box.clientHeight) {
      box.scrollTop = on.offsetTop - box.clientHeight / 2 + on.offsetHeight / 2;
    }
  });
}

function onEnter() {
  clearTimeout(closeTimer);
  closeTimer = null;
  const wasOpen = open.value;
  hovered.value = true;
  if (!wasOpen) scrollActiveIntoView();
}

function onLeave() {
  clearTimeout(closeTimer);
  closeTimer = setTimeout(() => {
    closeTimer = null;
    hovered.value = false;
  }, 240);
}

function togglePin() {
  pinned.value = !pinned.value;
  if (pinned.value) scrollActiveIntoView();
}

function onSearchKey(e) {
  if (e.key === 'Escape') {
    e.stopPropagation();
    if (searchQuery.value) {
      searchQuery.value = '';
    } else {
      inputFocused.value = false;
      pinned.value = false;
      searchInputEl.value?.blur();
    }
  }
}
</script>

<template>
  <nav v-if="totalCount >= 2" class="outline" :class="{ open, pinned }" aria-label="对话大纲" @mouseenter="onEnter" @mouseleave="onLeave">
    <div class="rail" :style="{ height: `min(${Math.max(railItems.length, 2) * 10}px, 42vh)` }">
      <i
        v-for="(it, i) in railItems"
        :key="it.id"
        class="tick"
        :class="[it.kind, { on: it.id === active }]"
        :style="{ top: tickTop(i) }"
      />
    </div>

    <div class="panel">
      <div class="panel-head">
        <div class="filters" role="tablist" aria-label="大纲过滤">
          <button
            v-for="f in filters"
            :key="f.value"
            type="button"
            role="tab"
            :aria-selected="filterMode === f.value"
            class="fbtn"
            :class="{ on: filterMode === f.value }"
            :title="f.title"
            @click="setFilter(f.value)"
          >
            {{ f.label }}
          </button>
        </div>
        <button
          type="button"
          class="pin-btn"
          :class="{ on: pinned }"
          :title="pinned ? '取消固定大纲' : '固定大纲面板'"
          :aria-pressed="pinned"
          :aria-label="pinned ? '取消固定大纲' : '固定大纲面板'"
          @click="togglePin"
        >
          <Icon :name="pinned ? 'pin-off' : 'pin'" :size="13" />
        </button>
      </div>

      <div class="search-bar">
        <Icon name="search" :size="13" class="search-ico" />
        <input
          ref="searchInputEl"
          v-model="searchQuery"
          type="text"
          class="search-in"
          placeholder="筛选当前对话…"
          autocomplete="off"
          spellcheck="false"
          aria-label="筛选当前对话大纲"
          @focus="inputFocused = true"
          @blur="inputFocused = false"
          @keydown="onSearchKey"
        />
        <button v-if="searchQuery" type="button" class="clear-btn" title="清除" aria-label="清除" @click="searchQuery = ''; searchInputEl?.focus()">
          <Icon name="close" :size="12" />
        </button>
      </div>

      <div ref="listEl" class="list">
        <div v-if="!items.length" class="empty">
          {{ searchQuery.trim() ? '没有匹配的条目' : '当前筛选下没有条目' }}
        </div>
        <button
          v-for="it in items"
          :key="it.id"
          type="button"
          class="item"
          :class="[it.kind, { on: it.id === active, err: it.isError }]"
          :title="it.title"
          @click="jump(it)"
        >
          <span v-if="filterMode === 'user'" class="role user no">#{{ it.userNo }}</span>
          <span v-else class="role" :class="[it.kind, { err: it.isError }]">{{ it.roleLabel }}</span>
          <span class="txt">{{ it.text }}</span>
          <span v-if="it.entryId || it.toolCallId" class="link-btn" title="复制直达链接" role="button" tabindex="-1" @click.stop="copyLink(it)">
            <Icon name="link" :size="12" />
          </span>
        </button>
      </div>

      <div class="status">
        <span>{{ n === totalCount ? `共 ${totalCount} 条` : `显示 ${n} / 全部 ${totalCount} 条` }}</span>
      </div>
    </div>
  </nav>
</template>

<style scoped>
.outline { position: absolute; top: 44%; right: calc(var(--sb, 0px) + 4px); transform: translateY(-50%); z-index: 6; padding: 10px 8px; }
.rail { position: relative; width: 18px; min-height: 24px; opacity: 0.55; transition: opacity 0.15s ease; }
.outline.open .rail { opacity: 1; }
.tick { position: absolute; right: 0; width: 9px; height: 2px; margin-top: -1px; border-radius: 2px; background: var(--text-3); transition: width 0.15s var(--ease-out), background 0.15s; }
.tick.user { width: 12px; }
.tick.tool { width: 6px; opacity: 0.65; }
.tick.on { width: 18px; opacity: 1; background: var(--text); }

.panel {
  position: absolute; right: 100%; top: 50%; transform: translate(6px, -50%);
  width: clamp(400px, 38vw, 620px);
  max-width: calc(100vw - 56px);
  max-height: min(74vh, 660px);
  display: flex; flex-direction: column;
  background: var(--elev); border: 1px solid var(--line); border-radius: var(--r-lg); box-shadow: var(--shadow-lg);
  opacity: 0; visibility: hidden; pointer-events: none;
  transition: opacity 0.15s ease, transform 0.16s var(--ease-out), visibility 0s linear 0.15s;
}
.outline.open .panel {
  opacity: 1; visibility: visible; pointer-events: auto;
  transform: translate(0, -50%);
  transition-delay: 0.04s, 0.04s, 0s;
}

.panel-head {
  flex: none;
  display: flex; align-items: center; gap: 6px;
  padding: 7px 8px 6px;
  border-bottom: 1px solid var(--line-2);
}
.filters {
  flex: 1; min-width: 0;
  display: flex; align-items: center; gap: 2px;
  padding: 2px;
  border-radius: var(--r-sm);
  background: var(--hover);
}
.fbtn {
  flex: 1; min-width: 0;
  height: 24px; padding: 0 6px;
  border: 0; border-radius: calc(var(--r-sm) - 2px);
  background: transparent; color: var(--text-2);
  font: inherit; font-size: var(--fs-xs); font-weight: 500;
  cursor: pointer; white-space: nowrap;
  transition: background 0.12s ease, color 0.12s ease;
}
.fbtn:hover { color: var(--text); }
.fbtn.on { background: var(--panel); color: var(--text); box-shadow: var(--shadow-sm); }

.pin-btn {
  flex: none;
  width: 26px; height: 26px; padding: 0;
  border: 0; border-radius: var(--r-sm);
  background: transparent; color: var(--text-3);
  cursor: pointer; display: inline-flex; align-items: center; justify-content: center;
  transition: background 0.12s ease, color 0.12s ease;
}
.pin-btn:hover { background: var(--hover); color: var(--text); }
.pin-btn.on { background: var(--active-pill); color: var(--text); }

.search-bar {
  flex: none;
  display: flex; align-items: center; gap: 6px;
  height: 32px; padding: 0 10px;
  border-bottom: 1px solid var(--line-2);
}
.search-ico { flex: none; color: var(--text-3); }
.search-in {
  flex: 1; min-width: 0;
  border: 0; outline: none; background: transparent;
  color: var(--text); font: inherit; font-size: var(--fs-xs);
}
.search-in::placeholder { color: var(--text-3); }
.clear-btn {
  flex: none;
  width: 20px; height: 20px; padding: 0;
  border: 0; border-radius: var(--r-xs);
  background: transparent; color: var(--text-3);
  cursor: pointer; display: inline-flex; align-items: center; justify-content: center;
}
.clear-btn:hover { background: var(--hover); color: var(--text); }

.list {
  flex: 1; min-height: 80px;
  overflow-y: auto; overscroll-behavior: contain;
  padding: 6px;
}
.empty { padding: 24px 10px; text-align: center; color: var(--text-3); font-size: var(--fs-xs); }

.item {
  display: flex; align-items: center; gap: 7px;
  width: 100%; height: 29px; padding: 0 8px;
  border: 0; border-radius: var(--r-sm);
  background: none; text-align: left; cursor: pointer;
  color: var(--text-2); font: inherit; font-size: var(--fs-sm); line-height: 1;
  transition: background 0.12s ease, color 0.12s ease;
}
.item:hover { background: var(--hover); color: var(--text); }
.item.on { color: var(--text); background: var(--active-pill); font-weight: 500; }
.item.user .txt { color: var(--text); }
.item.tool { height: 26px; font-size: var(--fs-xs); color: var(--text-3); }
.item.tool:hover { color: var(--text-2); }
.item.tool.on { color: var(--text); }
.item.err .txt { color: var(--err); }

.role {
  flex: none;
  padding: 0 6px;
  border-radius: var(--r-xs);
  font-size: 11px; line-height: 18px; font-weight: 500;
  white-space: nowrap;
  max-width: 96px; overflow: hidden; text-overflow: ellipsis;
}
.role.no { min-width: 24px; text-align: center; font-variant-numeric: tabular-nums; }
.role.user {
  color: var(--hl-number);
  background: color-mix(in srgb, var(--hl-number) 13%, transparent);
}
.role.assistant {
  color: var(--ok);
  background: color-mix(in srgb, var(--ok) 13%, transparent);
}
.role.tool {
  color: var(--warn);
  background: color-mix(in srgb, var(--warn) 13%, transparent);
  font-family: var(--font-code); font-weight: 500;
}
.role.bash {
  color: var(--hl-title);
  background: color-mix(in srgb, var(--hl-title) 13%, transparent);
  font-family: var(--font-code);
}
.role.system {
  color: var(--text-2);
  background: var(--hover);
}
.role.err {
  color: var(--err);
  background: color-mix(in srgb, var(--err) 14%, transparent);
}

.txt {
  flex: 1; min-width: 0;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  line-height: 1.35;
}
.item.tool .txt { font-family: var(--font-code); }
.link-btn {
  flex: none;
  display: inline-flex; align-items: center; justify-content: center;
  width: 20px; height: 20px;
  border-radius: var(--r-xs);
  color: var(--text-3);
  opacity: 0;
  transition: opacity 0.12s ease, background 0.12s ease, color 0.12s ease;
}
.item:hover .link-btn { opacity: 1; }
.link-btn:hover { background: var(--active); color: var(--text); }

.status {
  flex: none;
  padding: 5px 10px;
  border-top: 1px solid var(--line-2);
  font-size: 11px; color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

@media (max-width: 768px), (hover: none) {
  .outline { display: none; }
}
</style>