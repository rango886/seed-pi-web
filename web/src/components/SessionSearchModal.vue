<script setup>
import { ref, computed, watch, nextTick } from 'vue';
import { S, openSession, newSession, newTempSession, openDirPicker } from '../store.js';
import { UI, view, closeDrawer } from '../settings.js';
import { http } from '../api.js';
import { normPath } from '../util.js';
import Icon from './Icon.vue';

const query = ref('');
const scope = ref('all'); // 'all' | 'dir' | 'starred' | 'archived'
const selected = ref(0);
const inputEl = ref(null);
const listEl = ref(null);
const allSessions = ref([]);
const loading = ref(false);
let fetchSeq = 0;

const base = (p) => (p || '').split(/[\\/]/).filter(Boolean).pop() || '';
const activeKey = computed(() => normPath(S.agent?.sessionFile || S.detached?.file || S.lazy?.file));

const scopes = [
  { value: 'all', label: '全部' },
  { value: 'dir', label: '当前目录' },
  { value: 'starred', label: '已收藏' },
  { value: 'archived', label: '已归档' },
];

const sourceSessions = computed(() => {
  const list = allSessions.value.length ? allSessions.value : S.sessions;
  const known = new Set(list.map((s) => normPath(s.file)));
  const unsaved = S.agents
    .filter((a) => a.sessionFile && !known.has(normPath(a.sessionFile)))
    .map((a) => ({
      file: a.sessionFile,
      cwd: a.cwd,
      title: a.sessionName || '新会话',
      modified: new Date().toISOString(),
      messages: 0,
      unsaved: true,
    }));
  return [...unsaved, ...list];
});

const quickActions = computed(() => [
  { id: 'act-new', kind: 'action', icon: 'newchat', label: '当前目录新建对话', key: 'Alt+N', run: () => { newSession(); closeDrawer(); } },
  ...(UI.tempShow ? [{ id: 'act-temp', kind: 'action', icon: 'tempchat', label: '新建临时对话', key: 'Alt+T', run: () => { newTempSession(); closeDrawer(); } }] : []),
  { id: 'act-dir', kind: 'action', icon: 'folderplus', label: '选择目录新建对话', key: 'Alt+Shift+N', run: () => { openDirPicker('new'); closeDrawer(); } },
  { id: 'act-settings', kind: 'action', icon: 'settings', label: '界面设置', key: 'Ctrl+,', run: () => { view.settingsOpen = true; } },
]);

const sections = computed(() => {
  const words = query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const match = (text) => words.every((w) => text.toLowerCase().includes(w));
  const out = [];

  if (scope.value === 'all') {
    const acts = words.length ? quickActions.value.filter((a) => match(`${a.label} ${a.key}`)) : quickActions.value.slice(0, 3);
    if (acts.length) out.push({ title: '快捷操作', items: acts });
  }

  const byScope = sourceSessions.value.filter((s) => {
    if (scope.value === 'archived') return !!s.archived;
    if (s.archived) return false;
    if (scope.value === 'dir') return normPath(s.cwd) === normPath(S.cwd);
    if (scope.value === 'starred') return !!s.starred;
    return true;
  });

  const matched = byScope
    .filter((s) => !words.length || match(`${s.title || ''} ${s.cwd || ''}`))
    .sort((a, b) => (Date.parse(b.modified) || 0) - (Date.parse(a.modified) || 0));

  if (scope.value === 'all') {
    const starred = matched.filter((s) => s.starred).slice(0, 8);
    const others = matched.filter((s) => !s.starred).slice(0, 50);
    if (starred.length) {
      out.push({
        title: '收藏',
        items: starred.map((s) => ({ id: 'star:' + s.file, kind: 'session', icon: 'star', label: s.title, detail: base(s.cwd), session: s })),
      });
    }
    if (others.length) {
      out.push({
        title: '对话',
        items: others.map((s) => ({ id: 'sess:' + s.file, kind: 'session', icon: 'circle', label: s.title, detail: base(s.cwd), session: s })),
      });
    }
  } else if (matched.length) {
    out.push({
      title: scope.value === 'starred' ? '已收藏的对话' : scope.value === 'archived' ? '已归档的对话' : '当前目录对话',
      items: matched.slice(0, 60).map((s) => ({ id: 'sess:' + s.file, kind: 'session', icon: s.starred ? 'star' : 'circle', label: s.title, detail: base(s.cwd), session: s })),
    });
  }

  return out;
});

const flat = computed(() => sections.value.flatMap((sec) => sec.items));

function indexOf(item) {
  return flat.value.indexOf(item);
}

function close() {
  view.searchOpen = false;
}

function runItem(item) {
  if (!item) return;
  close();
  if (item.kind === 'action') {
    item.run();
  } else if (item.session) {
    openSession(item.session.file);
    closeDrawer();
  }
}

function scrollSelected() {
  nextTick(() => listEl.value?.querySelector('.srow.active')?.scrollIntoView({ block: 'nearest' }));
}

function onKey(e) {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    close();
    return;
  }
  const n = flat.value.length;
  if (!n) return;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    selected.value = (selected.value + 1) % n;
    scrollSelected();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    selected.value = (selected.value - 1 + n) % n;
    scrollSelected();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    runItem(flat.value[selected.value]);
  }
}

watch([query, scope], () => {
  selected.value = 0;
});

watch(
  () => view.searchOpen,
  async (open) => {
    if (!open) return;
    query.value = '';
    scope.value = 'all';
    selected.value = 0;
    nextTick(() => inputEl.value?.focus());
    const seq = ++fetchSeq;
    loading.value = true;
    try {
      const list = await http.get('/api/sessions', { all: 1 });
      if (seq === fetchSeq && Array.isArray(list)) allSessions.value = list;
    } catch {
      if (seq === fetchSeq) allSessions.value = [];
    } finally {
      if (seq === fetchSeq) loading.value = false;
    }
  },
);
</script>

<template>
  <Teleport to="body">
    <Transition name="sm">
      <div v-if="view.searchOpen" class="modal-mask search-mask" @mousedown.self="close">
        <div class="modal search-modal" role="dialog" aria-label="搜索对话" @keydown="onKey">
          <div class="search-head">
            <input
              ref="inputEl"
              v-model="query"
              class="search-input"
              placeholder="搜索对话…"
              autocomplete="off"
              spellcheck="false"
            />
            <button v-if="query" type="button" class="clear-btn" title="清除" @click="query = ''; inputEl?.focus()">
              <Icon name="close" :size="14" />
            </button>
          </div>

          <div ref="listEl" class="search-body">
            <div v-if="!sections.length" class="search-empty">
              {{ loading ? '正在加载对话…' : '没有匹配的对话' }}
            </div>
            <template v-for="sec in sections" :key="sec.title">
              <div class="sec-title">{{ sec.title }}</div>
              <button
                v-for="item in sec.items"
                :key="item.id"
                type="button"
                class="srow"
                :class="{ active: indexOf(item) === selected, current: item.session && normPath(item.session.file) === activeKey }"
                @mouseenter="selected = indexOf(item)"
                @click="runItem(item)"
              >
                <Icon :name="item.icon" :size="15" class="sicon" :class="{ filled: item.icon === 'star' }" />
                <span class="ellipsis grow sname">{{ item.label }}</span>
                <span v-if="item.detail" class="sdetail ellipsis">{{ item.detail }}</span>
                <kbd v-if="item.key" class="skey">{{ item.key }}</kbd>
              </button>
            </template>
          </div>

          <div class="search-foot" role="tablist" aria-label="搜索范围">
            <button
              v-for="tab in scopes"
              :key="tab.value"
              type="button"
              role="tab"
              :aria-selected="scope === tab.value"
              class="pill"
              :class="{ on: scope === tab.value }"
              @click="scope = tab.value; inputEl?.focus()"
            >
              {{ tab.label }}
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.search-mask { padding-top: 13vh; }
.search-modal { width: min(620px, 92vw); max-width: 92vw; max-height: min(560px, 76vh); }
.search-head { display: flex; align-items: center; gap: 8px; padding: 0 14px 0 20px; height: 52px; border-bottom: 1px solid var(--line-2); flex: none; }
.search-input { flex: 1; min-width: 0; border: 0; outline: none; background: transparent; color: var(--text); font-size: calc(var(--fs) + 1px); }
.search-input::placeholder { color: var(--text-3); }
.clear-btn { width: 26px; height: 26px; border: 0; border-radius: var(--r-sm); background: transparent; color: var(--text-3); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }
.clear-btn:hover { background: var(--hover); color: var(--text); }

.search-body { flex: 1; min-height: 160px; overflow-y: auto; padding: 8px 10px 10px; }
.sec-title { padding: 10px 10px 5px; font-size: var(--fs-xs); color: var(--text-3); font-weight: 500; }
.sec-title:first-child { padding-top: 4px; }
.srow {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  height: 36px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--r-md);
  background: transparent;
  color: var(--text);
  text-align: left;
  cursor: pointer;
  font-size: var(--fs-sm);
  transition: background 0.1s ease;
}
.srow.active { background: var(--hover); }
.srow.current .sname { font-weight: 500; }
.sicon { color: var(--icon); flex: none; }
.sicon.filled :deep(path) { fill: currentColor; }
.sdetail { max-width: 150px; color: var(--text-3); font-size: var(--fs-xs); flex: none; }
.skey {
  flex: none;
  padding: 2px 7px;
  border-radius: var(--r-xs);
  background: var(--hover);
  color: var(--text-3);
  font-family: var(--font-code);
  font-size: 11px;
  line-height: 1.4;
}
.search-empty { padding: 36px 12px; text-align: center; color: var(--text-3); font-size: var(--fs-sm); }

.search-foot {
  flex: none;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 10px 14px;
  border-top: 1px solid var(--line-2);
}
.pill {
  height: 28px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--r-pill);
  background: transparent;
  color: var(--text-2);
  font-size: var(--fs-xs);
  font-weight: 500;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease;
}
.pill:hover { background: var(--hover); color: var(--text); }
.pill.on { background: var(--active-pill); color: var(--text); }

.sm-enter-active, .sm-leave-active { transition: opacity 0.16s ease; }
.sm-enter-active .search-modal, .sm-leave-active .search-modal { transition: transform 0.18s var(--ease-out), opacity 0.16s ease; }
.sm-enter-from, .sm-leave-to { opacity: 0; }
.sm-enter-from .search-modal, .sm-leave-to .search-modal { opacity: 0; transform: translateY(-6px) scale(0.975); }
@media (prefers-reduced-motion: reduce) {
  .sm-enter-active, .sm-leave-active, .sm-enter-active .search-modal, .sm-leave-active .search-modal { transition: none; }
}
</style>
