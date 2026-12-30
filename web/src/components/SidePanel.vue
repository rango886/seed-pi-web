<script setup>
import { ref, reactive, computed, watch, onMounted, onUnmounted } from 'vue';
import { S, openSession, deleteSession, setSessionArchived, setSessionStarred, renameSession, sessionStatus, setSessionMode, isFav, newSession, newSessionIn, newTempSession, dirAllArchived, setDirArchived, deleteDirSessions } from '../store.js';
import { UI, view, toggleSide, closeDrawer, openMenu } from '../settings.js';
import Icon from './Icon.vue';
import DirectoryMenu from './DirectoryMenu.vue';
import SessionDisplayMenu from './SessionDisplayMenu.vue';
import SessionTooltip from './SessionTooltip.vue';
import { readSessionView, saveSessionView, matchesArchive, matchesStar, sessionInfo, compareSessions, compareSessionFolders, moveSessionFolder } from '../session-list.js';

const q = ref('');
const listElement = ref(null);
const listScrollbarWidth = ref(0);
const listScrolling = ref(false);
let scrollHideTimer;
let listObserver;

// 悬停信息卡 & 长标题平滑横向滚动
const hoverTip = ref(null);
let hoverTimer = null;
let scrollingTitle = null;

function hideTip() {
  clearTimeout(hoverTimer);
  hoverTimer = null;
  hoverTip.value = null;
  scrollingTitle?.classList.remove('marquee');
  scrollingTitle = null;
}

function onSessEnter(e, s) {
  const row = e.currentTarget;
  hideTip();
  // 浮层和滚动共用悬停延迟，扫过列表时保持省略号，不切换标题样式。
  hoverTimer = setTimeout(() => {
    if (!row.isConnected) return;
    hoverTip.value = { anchor: row.getBoundingClientRect(), session: s, status: stat(s) };
    const wrap = row.querySelector('.stitle-wrap');
    const txt = wrap.querySelector('.stitle');
    const overflow = txt.scrollWidth - wrap.clientWidth;
    if (overflow <= 2) return;
    const dist = overflow + 12;
    txt.style.setProperty('--marquee-x', `-${dist}px`);
    txt.style.setProperty('--marquee-dur', `${Math.max(1.6, dist / 48).toFixed(2)}s`);
    wrap.classList.add('marquee');
    scrollingTitle = wrap;
  }, 260);
}

function onListScroll() {
  hideTip();
  listScrolling.value = true;
  clearTimeout(scrollHideTimer);
  scrollHideTimer = setTimeout(() => { listScrolling.value = false; }, 800);
}
function syncListGutter() {
  const el = listElement.value;
  if (el) listScrollbarWidth.value = Math.max(0, el.offsetWidth - el.clientWidth);
}
onMounted(() => {
  syncListGutter();
  listObserver = new ResizeObserver(syncListGutter);
  listObserver.observe(listElement.value);
});
onUnmounted(() => {
  listObserver?.disconnect();
  clearTimeout(scrollHideTimer);
  hideTip();
});
const base = (p) => (p || '').split(/[\\/]/).filter(Boolean).pop() || p;
const newBtnLabel = computed(() => UI.newLabel?.trim() || '当前目录');
const tempBtnLabel = computed(() => UI.tempLabel?.trim() || '临时对话');
const dirBtnLabel = computed(() => UI.dirLabel?.trim() || '选择目录');

// 排序和显示设置跟随当前模式，各自记忆。
const sortBy = computed(() => cur.value.sort);
function saveSorting(patch) {
  if (patch.folderSort === 'custom' && !cur.value.folderOrder.length) {
    patch = { ...patch, folderOrder: groups.value.map((g) => g.path).filter(Boolean) };
  }
  saveUI(patch);
}
const norm = (p) => (p || '').replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
const activeSessionKey = computed(() => norm(S.agent?.sessionFile || S.detached?.file || S.lazy?.file));
const isActiveSession = (s) => !!activeSessionKey.value && norm(s.file) === activeSessionKey.value;
const isActiveGroup = (g) => g.items.some(isActiveSession);

// 还没写盘的新会话从进程列表补上
const unsaved = computed(() => {
  const known = new Set(S.sessions.map((s) => norm(s.file)));
  return S.agents
    .filter((a) => a.sessionFile && !known.has(norm(a.sessionFile)) && inMode(a.cwd))
    .map((a) => ({ file: a.sessionFile, cwd: a.cwd, title: a.sessionName || '新会话', modified: new Date().toISOString(), messages: 0, unsaved: true }));
});
const inMode = (cwd) => (S.sessionMode === 'all' ? true : S.sessionMode === 'fav' ? isFav(cwd) : norm(cwd) === norm(S.cwd));

function stat(s) {
  const st = sessionStatus(s.file);
  if (!st) return null;
  if (st.waiting) return { cls: 'wait', tip: '在等你操作（扩展弹窗）' };
  if (st.running) return { cls: 'run', tip: st.elsewhere ? 'AI 正在回复（另一个窗口在用）' : 'AI 正在回复' };
  if (st.unread) return { cls: 'new', tip: '有新回复还没看' };
  if (st.elsewhere) return { cls: 'busy', tip: '另一个窗口正在用' };
  return null;
}

const DIR_STATES = [
  ['wait', '在等你操作'],
  ['run', '正在回复'],
  ['new', '有新回复'],
  ['busy', '在别的窗口使用'],
];
function dirStat(g) {
  const count = {};
  for (const s of g.items) {
    const c = stat(s)?.cls;
    if (c) count[c] = (count[c] || 0) + 1;
  }
  const hit = DIR_STATES.filter(([c]) => count[c]);
  if (!hit.length) return null;
  return { cls: hit[0][0], tip: hit.map(([c, t]) => `${count[c]} 个${t}`).join(' · ') };
}
const dirStats = computed(() => {
  const m = new Map();
  for (const g of groups.value) if (g.path && isCollapsed(g.path)) m.set(g.path, dirStat(g));
  return m;
});

const modeUI = reactive(Object.fromEntries(['all', 'dir', 'fav'].map((m) => [m, readSessionView(localStorage, m)])));
const cur = computed(() => modeUI[S.sessionMode] || modeUI.dir);
function saveUI(patch) {
  Object.assign(cur.value, patch);
  saveSessionView(localStorage, S.sessionMode, cur.value);
}
const isCollapsed = (p) => cur.value.collapsed.includes(p);
const starredCollapsed = computed(() => !!cur.value.starredCollapsed);
function toggleStarred() {
  saveUI({ starredCollapsed: !cur.value.starredCollapsed });
}
function toggleDir(key) {
  const list = cur.value.collapsed;
  saveUI({ collapsed: list.includes(key) ? list.filter((x) => x !== key) : [...list, key] });
}
function expandAll() {
  saveUI({ collapsed: [] });
}
function collapseAll() {
  saveUI({ collapsed: groups.value.map((g) => g.path).filter(Boolean) });
}
function setDirLabel(v) {
  saveUI({ dirLabel: v });
}
function setLayout(v) {
  saveUI({ layout: v });
}
const layoutItems = () => [
  { label: '平铺显示', check: cur.value.layout === 'flat', run: () => setLayout('flat') },
  { label: '按目录折叠', check: cur.value.layout === 'group', run: () => setLayout('group') },
];
function dirMenu(e, path) {
  hideTip();
  const group = cur.value.layout === 'group';
  openMenu(e.clientX, e.clientY, [
    path && { label: '在此目录新建对话', icon: 'newchat', run: () => newIn(path) },
    path && { label: '复制路径', icon: 'copy', run: () => navigator.clipboard.writeText(path) },
    path && '-',
    path && (dirAllArchived(path)
      ? { label: '全部取消归档', icon: 'unarchive', run: () => setDirArchived(path, false) }
      : { label: '全部归档', icon: 'archive', run: () => setDirArchived(path, true) }),
    path && { label: '全部删除', icon: 'trash', danger: true, hint: 'Ctrl 跳过确认', run: (event) => deleteDirSessions(path, event) },
    path && '-',
    ...layoutItems(),
    group && '-',
    group && { label: '全部展开', run: expandAll },
    group && { label: '全部折叠', run: collapseAll },
    group && '-',
    group && { label: '显示完整路径', check: cur.value.dirLabel === 'path', run: () => setDirLabel('path') },
    group && { label: '只显示文件夹名称', check: cur.value.dirLabel === 'name', run: () => setDirLabel('name') },
  ].filter(Boolean));
}
function listMenu(e) {
  if (S.sessionMode === 'dir') return;
  e.preventDefault();
  e.stopPropagation();
  dirMenu(e);
}

const byDir = computed(() => S.sessionMode !== 'dir' && cur.value.layout === 'group');
const flat = computed(() => S.sessionMode !== 'dir' && cur.value.layout === 'flat');
const showSessionPath = computed(() => flat.value && cur.value.showPath);
const draggingFolder = ref('');
const folderDrop = ref(null);
const customFolders = computed(() => byDir.value && cur.value.folderSort === 'custom');
function endFolderDrag() {
  draggingFolder.value = '';
  folderDrop.value = null;
}
watch(() => [S.sessionMode, cur.value.layout, cur.value.folderSort], endFolderDrag);
function startFolderDrag(e, path) {
  if (!customFolders.value || e.target.closest?.('button')) {
    e.preventDefault();
    return;
  }
  draggingFolder.value = path;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', path);
}
function overFolder(e, path) {
  if (!customFolders.value || !draggingFolder.value || draggingFolder.value === path) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  const rect = e.currentTarget.getBoundingClientRect();
  folderDrop.value = { path, after: e.clientY > rect.top + rect.height / 2 };
}
function reorderFolder(source, target, after) {
  saveUI({ folderOrder: moveSessionFolder(cur.value.folderOrder, groups.value.map((g) => g.path).filter(Boolean), source, target, after) });
}
function dropFolder(e, path) {
  if (folderDrop.value?.path !== path || !draggingFolder.value) return;
  e.preventDefault();
  reorderFolder(draggingFolder.value, path, folderDrop.value.after);
  endFolderDrag();
}
function moveFolderKey(e, path) {
  if (!customFolders.value || !e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
  e.preventDefault();
  const paths = groups.value.map((g) => g.path).filter(Boolean);
  const down = e.key === 'ArrowDown';
  const target = paths[paths.indexOf(path) + (down ? 1 : -1)];
  if (target) reorderFolder(path, target, down);
}

// 收藏的对话（独立区块展示在侧栏顶部操作下方）
const starredSessions = computed(() => {
  if (cur.value.star === 'starred' || cur.value.showStarred === false) return [];
  const words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
  const cmp = compareSessions(sortBy.value);
  return [...S.sessions]
    .filter((s) => s.starred && inMode(s.cwd) && matchesArchive(s, cur.value.archive) && words.every((w) => `${s.title} ${s.cwd || ''}`.toLowerCase().includes(w)))
    .sort(cmp);
});

const emptyText = computed(() => {
  if (q.value.trim()) return '当前筛选下没有匹配的对话';
  if (cur.value.star === 'starred') {
    const hidden = cur.value.archive === 'active' && S.sessions.some((s) => inMode(s.cwd) && s.starred && s.archived);
    return hidden ? '收藏的对话都已归档，可在过滤菜单中切换到“全部”' : '暂无收藏的对话：悬停对话点击星标即可收藏';
  }
  if (cur.value.archive === 'archived') return '当前范围内没有已归档对话';
  if (cur.value.archive === 'active' && [...unsaved.value, ...S.sessions].some((s) => inMode(s.cwd) && s.archived)) return '当前范围内没有未归档对话，可在过滤菜单中查看已归档';
  if (S.sessionMode === 'all') return '还没有历史对话';
  if (S.sessionMode === 'fav') return S.favorites.length ? '收藏的目录还没有对话' : '还没有收藏的文件夹：在右侧文件树里右键文件夹即可收藏';
  return '这个目录还没有历史对话';
});

const groups = computed(() => {
  const words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
  const list = [...unsaved.value, ...S.sessions].filter((s) => inMode(s.cwd) && matchesArchive(s, cur.value.archive) && matchesStar(s, cur.value.star) && words.every((w) => `${s.title} ${s.cwd || ''}`.toLowerCase().includes(w)));
  const cmp = compareSessions(sortBy.value);

  if (byDir.value) {
    const by = new Map();
    for (const s of list) {
      const k = s.cwd || '';
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(s);
    }
    const label = (cwd) => {
      if (cur.value.dirLabel === 'path') return cwd || '(未知目录)';
      return (cwd || '').split(/[\\/]/).filter(Boolean).pop() || '(未知目录)';
    };
    return [...by.entries()]
      .map(([cwd, items]) => ({
        name: label(cwd),
        path: cwd,
        last: items.reduce((m, s) => Math.max(m, new Date(s.modified).getTime()), 0),
        items: items.sort(cmp),
      }))
      .sort(compareSessionFolders(cur.value.folderSort, cur.value.folderOrder));
  }

  if (flat.value) return list.length ? [{ name: '', items: list.sort(cmp) }] : [];
  if (sortBy.value.startsWith('name')) return list.length ? [{ name: '', items: list.sort(cmp) }] : [];

  const d0 = new Date();
  d0.setHours(0, 0, 0, 0);
  const t0 = d0.getTime();
  const DAY = 86400000;
  const buckets = [
    ['今天', t0],
    ['昨天', t0 - DAY],
    ['7 天内', t0 - 7 * DAY],
    ['30 天内', t0 - 30 * DAY],
    ['更早', -Infinity],
  ].map(([name, from]) => ({ name, from, items: [] }));
  for (const s of list) {
    const t = new Date(s.modified).getTime();
    buckets.find((b) => t >= b.from).items.push(s);
  }
  const result = buckets.filter((b) => b.items.length).map((b) => ({ ...b, items: b.items.sort(cmp) }));
  return sortBy.value === 'time-asc' ? result.reverse() : result;
});

const timeOf = (iso) => {
  const d = new Date(iso);
  const p2 = (n) => String(n).padStart(2, '0');
  const today = new Date().toDateString() === d.toDateString();
  return today ? `${p2(d.getHours())}:${p2(d.getMinutes())}` : `${p2(d.getMonth() + 1)}/${p2(d.getDate())}`;
};

function open(s) {
  hideTip();
  openSession(s.file);
  closeDrawer();
}
function newHere() {
  hideTip();
  newSession();
  closeDrawer();
}
function newIn(cwd) {
  hideTip();
  newSessionIn(cwd);
  closeDrawer();
}
function newTemp() {
  hideTip();
  newTempSession();
  closeDrawer();
}
function openSearch() {
  hideTip();
  view.searchOpen = true;
}
function sessionMenu(e, s) {
  hideTip();
  openMenu(e.clientX, e.clientY, [
    { label: '打开', icon: 'chat', run: () => open(s) },
    s.file === S.agent?.sessionFile && { label: '重命名', icon: 'edit', run: () => renameSession() },
    { label: '复制文件路径', icon: 'copy', run: () => navigator.clipboard.writeText(s.file) },
    ...(s.unsaved ? [] : ['-',
      { label: s.starred ? '取消收藏' : '收藏对话', icon: 'star', run: () => setSessionStarred(s, !s.starred) },
      { label: s.archived ? '取消归档' : '归档', icon: s.archived ? 'unarchive' : 'archive', run: () => setSessionArchived(s, !s.archived) },
      { label: '删除', icon: 'trash', danger: true, hint: 'Ctrl 跳过确认', run: (event) => deleteSession(s, event) },
    ]),
    ...(S.sessionMode === 'dir' ? [] : ['-', { label: '显示模式', children: layoutItems() }]),
  ].filter(Boolean));
}
</script>

<template>
  <aside class="side" :class="{ 'full-info': cur.showCount && cur.showTime }">
    <!-- 顶部品牌栏：左侧纯文字 Pi logo，右侧过滤、搜索、收起 -->
    <div class="brand">
      <div class="brand-logo">
        <span class="name">Pi</span>
      </div>
      <div class="grow" />
      <div class="brand-actions">
        <SessionDisplayMenu :mode="S.sessionMode" :settings="cur" @mode-change="setSessionMode" @sort-change="saveSorting" @change="saveUI" />
        <button type="button" class="ib search-btn" title="搜索对话 (Ctrl+K)" aria-label="搜索对话" @click="openSearch">
          <Icon name="search" :size="16" />
        </button>
        <button type="button" class="ib" :title="view.mobile ? '关闭' : '收起侧栏 (Ctrl+B)'" @click="toggleSide(false)">
          <Icon :name="view.mobile ? 'close' : 'sidebar'" :size="16" />
        </button>
      </div>
    </div>

    <div
      ref="listElement"
      class="list"
      :class="{ scrolling: listScrolling }"
      :style="{ '--list-scrollbar-width': listScrollbarWidth + 'px' }"
      @scroll.passive="onListScroll"
      @contextmenu="listMenu"
    >
      <!-- 竖向快捷新建操作：当前目录 / 临时对话 / 选择目录 -->
      <div v-if="UI.newShow || UI.tempShow || UI.dirShow" class="nav-actions">
        <button v-if="UI.newShow" type="button" class="nav-item" :aria-label="newBtnLabel" :title="`在当前目录新建对话 (Alt+N)\n${S.cwd || ''}`" @click="newHere">
          <Icon name="newchat" :size="16" class="nicon" />
          <span class="ellipsis">{{ newBtnLabel }}</span>
        </button>
        <button v-if="UI.tempShow" type="button" class="nav-item" :aria-label="tempBtnLabel" title="新建临时文件夹并开启对话 (Alt+T)" @click="newTemp">
          <Icon name="tempchat" :size="16" class="nicon" />
          <span class="ellipsis">{{ tempBtnLabel }}</span>
        </button>
        <DirectoryMenu v-if="UI.dirShow" :label="dirBtnLabel" @select="closeDrawer" />
      </div>

      <!-- 收藏的对话（不加前置星标图标，保持整列左对齐） -->
      <div v-if="starredSessions.length" class="section-block">
        <button type="button" class="sec-head" :class="{ closed: starredCollapsed }" @click="toggleStarred">
          <span>收藏</span>
          <Icon name="caret" :size="12" class="sec-caret" />
        </button>
        <template v-if="!starredCollapsed">
          <div
            v-for="s in starredSessions"
            :key="'star:' + s.file"
            class="sess saved"
            :class="{ active: isActiveSession(s) }"
            tabindex="0"
            @keydown.enter.self.prevent="open(s)"
            @click="open(s)"
            @mouseenter="onSessEnter($event, s)"
            @mouseleave="hideTip"
            @contextmenu.prevent.stop="sessionMenu($event, s)"
          >
            <span v-if="stat(s)?.cls" class="st" :class="stat(s).cls" :title="stat(s).tip" />
            <span class="stitle-wrap grow"><span class="stitle">{{ s.title }}</span></span>
            <span v-if="sessionInfo(s, cur, timeOf)" class="sinfo">{{ sessionInfo(s, cur, timeOf) }}</span>
            <button type="button" class="sess-action star on" title="取消收藏" aria-label="取消收藏" aria-pressed="true" @click.stop="setSessionStarred(s, false)"><Icon name="star" :size="14" /></button>
            <button type="button" class="sess-action arch" :title="s.archived ? '取消归档' : '归档'" :aria-label="s.archived ? '取消归档' : '归档'" @click.stop="setSessionArchived(s, !s.archived)"><Icon :name="s.archived ? 'unarchive' : 'archive'" :size="14" /></button>
            <button type="button" class="sess-action del" title="删除（Ctrl+点击跳过确认）" aria-label="删除" @click.stop="deleteSession(s, $event)"><Icon name="trash" :size="14" /></button>
          </div>
        </template>
      </div>

      <!-- 会话列表（可在过滤菜单「显示分组」里隐藏；只剩这一组时不显示“最近 / 项目”标题） -->
      <div v-if="cur.showRecent !== false" class="section-block sessions-block">
        <div v-if="byDir && groups.length && starredSessions.length" class="sec-label">项目</div>
        <div v-else-if="starredSessions.length && groups.length && !groups[0].name" class="sec-label">最近</div>

        <div v-if="!groups.length" class="empty">{{ emptyText }}</div>
        <template v-for="g in groups" :key="g.path || g.name">
          <div
            v-if="g.path"
            class="dirhead"
            :class="{ active: isActiveGroup(g), closed: isCollapsed(g.path), draggable: customFolders, dragging: draggingFolder === g.path, 'drop-before': folderDrop?.path === g.path && !folderDrop.after, 'drop-after': folderDrop?.path === g.path && folderDrop.after }"
            :title="g.path"
            :draggable="customFolders"
            :tabindex="customFolders ? 0 : undefined"
            @dragstart="startFolderDrag($event, g.path)"
            @dragover="overFolder($event, g.path)"
            @drop="dropFolder($event, g.path)"
            @dragend="endFolderDrag"
            @dragleave="folderDrop?.path === g.path && !$event.currentTarget.contains($event.relatedTarget) && (folderDrop = null)"
            @keydown="moveFolderKey($event, g.path)"
            @keydown.enter.self.prevent="toggleDir(g.path)"
            @keydown.space.self.prevent="toggleDir(g.path)"
            @click="toggleDir(g.path)"
            @contextmenu.prevent.stop="dirMenu($event, g.path)"
          >
            <span class="arrow"><Icon name="chevron" :size="12" /></span>
            <span v-if="dirStats.get(g.path)" class="st-slot" :title="dirStats.get(g.path).tip"><span class="st" :class="dirStats.get(g.path).cls" /></span>
            <Icon v-else name="folder" :size="15" class="ficon" />
            <span class="ellipsis grow">{{ g.name }}</span>
            <span class="gcount">{{ g.items.length }}</span>
            <button type="button" class="dir-act arch first" :title="dirAllArchived(g.path) ? '全部取消归档' : '归档目录下全部对话'" :aria-label="dirAllArchived(g.path) ? '全部取消归档' : '全部归档'" @click.stop="setDirArchived(g.path, !dirAllArchived(g.path))"><Icon :name="dirAllArchived(g.path) ? 'unarchive' : 'archive'" :size="14" /></button>
            <button type="button" class="dir-act del" title="删除目录下全部对话（Ctrl+点击跳过确认）" aria-label="全部删除" @click.stop="deleteDirSessions(g.path, $event)"><Icon name="trash" :size="14" /></button>
            <button type="button" class="dir-act dir-new" :title="`在这个目录新建对话\n${g.path}`" aria-label="在这个目录新建对话" @click.stop="newIn(g.path)"><Icon name="plus" :size="14" /></button>
          </div>
          <div v-else-if="g.name" class="gname">{{ g.name }}</div>

          <template v-if="!g.path || !isCollapsed(g.path)">
            <div
              v-for="s in g.items"
              :key="s.file"
              class="sess"
              :class="{ active: isActiveSession(s), child: !!g.path, saved: !s.unsaved }"
              tabindex="0"
              @keydown.enter.self.prevent="open(s)"
              @click="open(s)"
              @mouseenter="onSessEnter($event, s)"
              @mouseleave="hideTip"
              @contextmenu.prevent.stop="sessionMenu($event, s)"
            >
              <span v-if="g.path" class="st-slot"><span v-if="stat(s)?.cls" class="st" :class="stat(s).cls" :title="stat(s).tip" /></span>
              <span v-else-if="stat(s)?.cls" class="st" :class="stat(s).cls" :title="stat(s).tip" />
              <Icon v-if="s.archived" name="archive" :size="13" class="archive-mark" title="已归档" />
              <span class="stitle-wrap grow"><span class="stitle">{{ s.title }}</span></span>
              <span v-if="showSessionPath" class="sdir" :title="s.cwd">{{ cur.dirLabel === 'path' ? s.cwd : base(s.cwd) }}</span>
              <span v-if="sessionInfo(s, cur, timeOf)" class="sinfo">{{ sessionInfo(s, cur, timeOf) }}</span>
              <button v-if="!s.unsaved" type="button" class="sess-action star" :class="{ on: s.starred }" :title="s.starred ? '取消收藏' : '收藏对话'" :aria-label="s.starred ? '取消收藏' : '收藏对话'" :aria-pressed="!!s.starred" @click.stop="setSessionStarred(s, !s.starred)"><Icon name="star" :size="14" /></button>
              <button v-if="!s.unsaved" type="button" class="sess-action arch" :title="s.archived ? '取消归档' : '归档'" :aria-label="s.archived ? '取消归档' : '归档'" @click.stop="setSessionArchived(s, !s.archived)"><Icon :name="s.archived ? 'unarchive' : 'archive'" :size="14" /></button>
              <button v-if="!s.unsaved" type="button" class="sess-action del" title="删除（Ctrl+点击跳过确认）" aria-label="删除" @click.stop="deleteSession(s, $event)"><Icon name="trash" :size="14" /></button>
            </div>
          </template>
        </template>
      </div>
      <div v-else-if="!starredSessions.length" class="empty">已隐藏会话分组，可在过滤菜单的「显示分组」中打开</div>
    </div>

    <SessionTooltip :tip="hoverTip" />
  </aside>
</template>

<style scoped>
.side {
  --side-gutter: 10px;
  --side-inset: 10px;
  --session-indent: 42px;
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  background: var(--side-bg);
  user-select: none;
}

/* 顶部品牌栏：参考 ChatGPT 的纯文字 Logo */
.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 48px;
  padding: 0 var(--side-gutter) 0 calc(var(--side-gutter) + 6px);
  flex: none;
}
.brand-logo { display: inline-flex; align-items: center; min-width: 0; }
.name { font-size: calc(var(--fs) + 4px); font-weight: 700; line-height: 1; letter-spacing: 0.06em; color: var(--text); }
.brand-actions { display: inline-flex; align-items: center; gap: 2px; flex: none; }

.ib {
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  background: transparent;
  border-radius: var(--r-sm);
  color: var(--icon);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  transition: background 0.14s ease, color 0.14s ease;
}
.ib:hover { background: var(--hover); color: var(--icon-hover); }

/* 侧栏滚动容器 */
.list {
  --list-scroll-thumb: transparent;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-gutter: stable;
  padding: 2px max(0px, calc(var(--side-gutter) - var(--list-scrollbar-width, 0px))) 16px var(--side-gutter);
}
.list:is(:hover, .scrolling, :focus-visible, :has(:focus-visible)) { --list-scroll-thumb: var(--scroll); }
.list::-webkit-scrollbar-thumb { background-color: var(--list-scroll-thumb); transition: background-color 0.18s ease; }
.list::-webkit-scrollbar-thumb:hover { background-color: var(--text-3); }
@supports not selector(::-webkit-scrollbar) {
  .list { scrollbar-color: var(--list-scroll-thumb) transparent; }
}
@media (prefers-reduced-motion: reduce) {
  .list::-webkit-scrollbar-thumb { transition: none; }
}
@media (forced-colors: active) {
  .list { --scroll: CanvasText; --list-scroll-thumb: CanvasText; }
}

/* 竖向操作列表：当前目录 / 临时对话 / 选择目录 */
.nav-actions { display: flex; flex-direction: column; gap: 2px; margin-bottom: 14px; }
.nav-item {
  width: 100%;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  height: 34px;
  padding: 0 var(--side-inset);
  border: 0;
  border-radius: var(--r-md);
  background: transparent;
  color: var(--text);
  font-size: var(--fs-sm);
  cursor: pointer;
  text-align: left;
  transition: background 0.14s ease;
}
.nav-item:hover { background: var(--hover); }
.nav-item:active { background: var(--active); }
.nav-item .nicon { color: var(--icon); flex: none; transition: color 0.14s ease; }
.nav-item:hover .nicon { color: var(--icon-hover); }

/* 分区标题（收藏 / 项目 / 最近） */
.section-block { margin-bottom: 12px; }
.section-block:last-child { margin-bottom: 0; }
.sec-head {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px var(--side-inset);
  margin-bottom: 2px;
  border: 0;
  border-radius: var(--r-xs);
  background: transparent;
  color: var(--text-3);
  font-size: var(--fs-xs);
  font-weight: 500;
  cursor: pointer;
  transition: color 0.12s ease;
}
.sec-head:hover { color: var(--text-2); }
.sec-caret { transition: transform 0.16s var(--ease-out); }
.sec-head.closed .sec-caret { transform: rotate(-90deg); }
.sec-label { font-size: var(--fs-xs); font-weight: 500; color: var(--text-3); padding: 4px var(--side-inset) 4px; }

.gname { font-size: var(--fs-xs); font-weight: 500; color: var(--text-3); padding: 12px var(--side-inset) 4px; display: flex; align-items: center; gap: 6px; }
.gname:first-child { padding-top: 4px; }

/* 目录分组头 */
.dirhead {
  position: relative;
  display: flex;
  align-items: center;
  gap: 7px;
  height: 32px;
  padding: 0 var(--side-inset);
  border-radius: var(--r-md);
  cursor: pointer;
  color: var(--text);
  font-size: var(--fs-sm);
  font-weight: 500;
  margin: 2px 0;
  transition: background 0.12s ease;
}
.dirhead:first-child { margin-top: 0; }
.dirhead:hover { background: var(--hover); }
.dirhead.draggable { cursor: grab; }
.dirhead.dragging { opacity: 0.45; cursor: grabbing; }
.dirhead.drop-before::before, .dirhead.drop-after::before { content: ''; position: absolute; left: 6px; right: 6px; height: 2px; border-radius: 1px; background: var(--text-2); pointer-events: none; }
.dirhead.drop-before::before { top: -2px; }
.dirhead.drop-after::before { bottom: -2px; }
.dirhead.drop-before::after, .dirhead.drop-after::after { content: ''; position: absolute; left: 2px; width: 6px; height: 6px; border-radius: 50%; background: var(--text-2); pointer-events: none; }
.dirhead.drop-before::after { top: -4px; }
.dirhead.drop-after::after { bottom: -4px; }
.dirhead:focus-visible { outline: 2px solid var(--line-strong); outline-offset: -2px; }
.dirhead .arrow { width: 12px; height: 16px; flex: none; display: inline-flex; align-items: center; justify-content: center; color: var(--text-3); transform: rotate(90deg); transition: transform 0.15s var(--ease-out); }
.dirhead.closed .arrow { transform: rotate(0deg); }
.dirhead .ficon { color: var(--icon); }
.dirhead .gcount { margin-left: auto; }

.dir-act.first { margin-left: auto; }
.dir-new { margin-right: -4px; }
.dir-act { display: none; width: 24px; height: 24px; padding: 0; border: 0; border-radius: var(--r-sm); background: transparent; color: var(--icon); cursor: pointer; align-items: center; justify-content: center; flex: none; transition: background 0.12s ease, color 0.12s ease; }
.dir-act:hover { background: var(--active); color: var(--text); }
.dirhead:is(:hover, :focus-visible, :has(:focus-visible)) .dir-act { display: inline-flex; }
.dirhead:is(:hover, :focus-visible, :has(:focus-visible)) .gcount { display: none; }
.dirhead .dir-act :deep(.icon) { color: inherit; opacity: 1; }

/* 会话行 */
.sess.child { padding-left: calc(var(--session-indent) - 18px); }
.sess.child .st-slot { margin-right: -2px; }
.st-slot { width: 15px; height: 15px; flex: none; display: inline-flex; align-items: center; justify-content: center; }
.st-slot .st, .st-slot .st.run { margin: 0; }
.gcount { font-size: 11px; min-width: 18px; line-height: 18px; text-align: center; font-variant-numeric: tabular-nums; padding: 0 5px; border-radius: var(--r-pill); color: var(--text-3); }

.sess {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  margin-bottom: 1px;
  padding: 0 var(--side-inset);
  border-radius: var(--r-md);
  cursor: pointer;
  position: relative;
  color: var(--text-2);
  font-size: var(--fs-sm);
  transition: background 0.12s ease, color 0.12s ease;
}
.sess:hover { background: var(--hover); color: var(--text); }
.sess.active { background: var(--active-pill); color: var(--text); }

/* 标题容器：平时省略号，悬停且溢出时平滑横向滚动 */
.stitle-wrap { display: block; min-width: 0; overflow: hidden; }
.stitle { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; line-height: 1.4; }
/* 保持标题的块级盒子和行高不变，只让溢出的文字在外层裁剪区内平移。 */
@media (prefers-reduced-motion: no-preference) {
  .stitle-wrap.marquee { mask-image: linear-gradient(to right, #000 calc(100% - 12px), transparent); }
  .stitle-wrap.marquee .stitle {
    overflow: visible;
    text-overflow: clip;
    animation: sess-marquee var(--marquee-dur, 3s) linear infinite alternate;
  }
}
@keyframes sess-marquee {
  from { transform: translateX(0); }
  95%, 100% { transform: translateX(var(--marquee-x, 0px)); }
}

.sess.active .stitle { font-weight: 500; color: var(--text); }

.sdir { font-size: var(--fs-xs); color: var(--text-3); flex: none; max-width: 82px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sinfo { font-size: var(--fs-xs); color: var(--text-3); flex: none; font-variant-numeric: tabular-nums; text-align: right; white-space: nowrap; }

/* 默认的条数和时间与三个操作按钮共用等宽空间，避免悬停时省略号左右跳。 */
.sess.saved { --action-size: 24px; }
@media (hover: hover) {
  .full-info .sess.saved .sinfo { min-width: calc(3 * var(--action-size)); }
}
.sess-action + .sess-action { margin-left: -8px; }
.sess-action {
  display: none;
  width: var(--action-size);
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--icon);
  cursor: pointer;
  align-items: center;
  justify-content: center;
  flex: none;
  transition: background 0.12s ease, color 0.12s ease;
}
.sess:is(:hover, :focus-visible, :has(:focus-visible)) .sess-action { display: inline-flex; }
.sess.saved:is(:hover, :focus-visible, :has(:focus-visible)) :is(.sinfo, .sdir) { display: none; }
.sess-action:hover { background: var(--active); color: var(--text); }
.del:hover { background: var(--err); color: #fff; }
.archive-mark { color: var(--text-3); }
.star.on :deep(path) { fill: currentColor; }
.sess:focus-visible { outline: 2px solid var(--line-strong); outline-offset: -2px; }

/* 会话状态指示器 */
.st { width: 7px; height: 7px; flex: none; margin-right: -1px; border-radius: 50%; position: relative; }
.st.run { border: 1.8px solid var(--text-2); border-right-color: transparent; width: 10px; height: 10px; margin: 0 -2px 0 -1px; animation: st-spin 0.75s linear infinite; }
.st.new { background: var(--text); }
.st.wait { background: var(--warn); }
.st.busy { border: 1.5px solid var(--text-3); }
@keyframes st-spin { to { transform: rotate(360deg); } }

.empty { padding: 28px 12px; text-align: center; font-size: var(--fs-xs); color: var(--text-3); line-height: 1.6; }

@media (hover: none) {
  .dir-new { display: inline-flex; }
  .dirhead .gcount { display: none; }
  .sess:hover:not(:focus-visible):not(:has(:focus-visible)) .sess-action { display: none; }
  .sess.saved:hover:not(:focus-visible):not(:has(:focus-visible)) :is(.sinfo, .sdir) { display: inline; }
}
</style>
