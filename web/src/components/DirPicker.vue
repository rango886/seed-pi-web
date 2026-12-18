<!-- 选目录的窗口：Codex 风格无框双栏布局（左栏收藏/最近，右栏无边框路径栏 + 目录树） -->
<script setup>
import { ref, computed, watch, nextTick } from 'vue';
import { S, openDir, newSessionIn, chooseDirectory, openInNewTab, toast, isFav, toggleFavorite, moveFavorite } from '../store.js';
import { openMenu } from '../settings.js';
import { http } from '../api.js';
import { relTime } from '../util.js';
import Icon from './Icon.vue';
import DirTreeNode from './DirTreeNode.vue';

const mode = computed(() => S.dirPickerMode || 'switch');
const norm = (p) => (p || '').replace(/[\\/]+$/, '').toLowerCase();
const same = (a, b) => !!a && !!b && norm(a) === norm(b);
const withSep = (p) => (!p || /[\\/]$/.test(p) ? p : p + (p.includes('\\') ? '\\' : '/'));
const dirName = (p) => (p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
const parentPath = (p) => {
  const clean = (p || '').replace(/[\\/]+$/, '');
  const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  return idx > 0 ? clean.slice(0, idx) : '';
};

const roots = ref([]);
const current = ref('');
const rowAt = ref('');
const pathInput = ref('');
const error = ref('');
const recent = ref([]);
const inputEl = ref(null);
const ghostEl = ref(null);
const cmd = ref(null);
const ver = ref(0);

function select(p, row = '') {
  current.value = p;
  pathInput.value = withSep(p);
  cmd.value = null;
  rowAt.value = row;
}
const pickInTree = (p) => select(p);
const rowFav = (p) => 'fav:' + norm(p);
const rowRecent = (p) => 'recent:' + norm(p);

async function reveal(p, row = '') {
  if (!p) return;
  try {
    if (!roots.value.length) roots.value = await http.get('/api/fs/roots');
    if (!roots.value.some((r) => norm(p).startsWith(norm(r.path)))) throw new Error(`找不到 ${p} 所在的磁盘`);
    select(p, row);
    error.value = '';
  } catch (e) {
    error.value = e.message;
  }
}

async function dirOf(p) {
  try {
    const r = await http.get('/api/fs/stat', { path: p });
    return r.exists && r.dir ? r.path : '';
  } catch {
    return '';
  }
}

async function go() {
  const p = pathInput.value.trim();
  if (!p) return;
  const dir = await dirOf(p);
  if (dir) return reveal(dir);
  try {
    const r = await http.post('/api/fs/mkdir', { path: p });
    ver.value++;
    await reveal(r.path);
    if (r.created) toast(`已新建目录 ${r.path}`);
  } catch (e) {
    error.value = e.message;
  }
}

let syncTimer = 0;
watch(pathInput, (v) => {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(async () => {
    const p = (v || '').trim();
    if (!p || same(p, current.value)) return;
    const dir = await dirOf(p);
    if (dir && !same(dir, current.value)) reveal(dir);
  }, 260);
});

const ghost = computed(() => {
  const v = pathInput.value;
  if (!v || same(v, current.value)) return '';
  const n = norm(v);
  const low = v.toLowerCase();
  const hit = recent.value
    .map((r) => r.cwd)
    .filter((p) => p && norm(p) !== n && p.toLowerCase().startsWith(low))
    .sort((a, b) => a.length - b.length)[0];
  return hit ? hit.slice(v.length) : '';
});
function acceptGhost() {
  if (!ghost.value) return false;
  pathInput.value += ghost.value;
  return true;
}
function syncGhostScroll() {
  if (inputEl.value && ghostEl.value) ghostEl.value.scrollLeft = inputEl.value.scrollLeft;
}
watch(pathInput, () => nextTick(syncGhostScroll));
function onPathKey(e) {
  if (e.key === 'Enter') {
    e.preventDefault();
    return go();
  }
  const atEnd = inputEl.value?.selectionStart === pathInput.value.length;
  if (atEnd && (e.key === 'Tab' || e.key === 'ArrowRight') && acceptGhost()) e.preventDefault();
}

function treeMenu(e, path) {
  const all = !path;
  openMenu(e.clientX, e.clientY, [
    ...(all ? [] : [{ label: isFav(path) ? '取消收藏这个文件夹' : '收藏这个文件夹', icon: 'star', run: () => toggleFavorite(path) }]),
    { label: all ? '全部展开' : '展开所有子目录', run: () => (cmd.value = { mode: 'expand', target: path }) },
    { label: all ? '全部折叠' : '折叠所有子目录', run: () => (cmd.value = { mode: 'collapse', target: path }) },
  ]);
}
function favMenu(e, p) {
  openMenu(e.clientX, e.clientY, [{ label: '取消收藏', icon: 'star', run: () => toggleFavorite(p) }]);
}

const dragFav = ref('');
const dropOn = ref(null);
const favCls = (p) => ({
  active: rowAt.value === rowFav(p),
  dragging: dragFav.value === p,
  'drop-before': dropOn.value?.key === norm(p) && !dropOn.value.after,
  'drop-after': dropOn.value?.key === norm(p) && dropOn.value.after,
});

function endFavDrag() {
  dragFav.value = '';
  dropOn.value = null;
}
function onFavDragStart(e, p) {
  dragFav.value = p;
  dropOn.value = null;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', p);
}
function onFavDragOver(e, p) {
  if (!dragFav.value) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  if (norm(p) === norm(dragFav.value)) {
    dropOn.value = null;
    return;
  }
  const r = e.currentTarget.getBoundingClientRect();
  dropOn.value = { key: norm(p), after: e.clientY > r.top + r.height / 2 };
}
function onFavDragLeave(p) {
  if (dropOn.value?.key === norm(p)) dropOn.value = null;
}
function onFavDrop(e) {
  if (!dragFav.value) return;
  e.preventDefault();
  const from = dragFav.value;
  const d = dropOn.value;
  endFavDrag();
  if (d) moveFavorite(from, d.key, d.after);
}

async function clearRecent() {
  try {
    await http.del('/api/recent-dirs');
    recent.value = [];
    if (rowAt.value.startsWith('recent:')) rowAt.value = '';
    toast('已清空最近使用', 'success', 1500);
  } catch (e) {
    toast(e.message, 'error');
  }
}

const LEFT_KEY = 'seed-pi-web-dirpicker-left';
const LEFT_DEFAULT = 256;
const leftW = ref(Number(localStorage.getItem(LEFT_KEY)) || LEFT_DEFAULT);
const mainEl = ref(null);
const resizing = ref(false);
function clampLeft(w) {
  const max = Math.max(200, (mainEl.value?.clientWidth || 900) - 340);
  return Math.round(Math.max(190, Math.min(max, w)));
}
function startLeftResize(e) {
  const start = e.clientX;
  const init = leftW.value;
  resizing.value = true;
  const move = (ev) => (leftW.value = clampLeft(init + ev.clientX - start));
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    document.body.style.cursor = '';
    resizing.value = false;
    localStorage.setItem(LEFT_KEY, leftW.value);
  };
  document.body.style.cursor = 'col-resize';
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}
function resetLeft() {
  leftW.value = LEFT_DEFAULT;
  localStorage.removeItem(LEFT_KEY);
}

function close() {
  S.dirPicker = false;
}

function openCurrent(e) {
  const p = current.value;
  if (!p) return;
  if (e?.ctrlKey || e?.metaKey) return newTab();
  if (mode.value === 'new') newSessionIn(p);
  else if (mode.value === 'compose') chooseDirectory(p);
  else openDir(p);
  close();
}
function openNow(p) {
  select(p);
  openCurrent();
}
function newTab() {
  if (!current.value) return;
  openInNewTab(current.value, { newSession: mode.value !== 'switch' });
  close();
}

watch(
  () => S.dirPicker,
  async (v) => {
    if (!v) return;
    error.value = '';
    recent.value = await http.get('/api/recent-dirs').catch(() => []);
    await reveal(S.cwd || S.info.home);
    nextTick(() => inputEl.value?.focus());
  },
);

function onKey(e) {
  if (e.key === 'Escape') {
    e.stopPropagation();
    close();
  }
}
</script>

<template>
  <div v-if="S.dirPicker" class="modal-mask" @mousedown.self="close" @keydown="onKey">
    <div class="modal dirs" role="dialog" aria-label="选择目录">
      <div ref="mainEl" class="main" :class="{ resizing }">
        <!-- 左侧暖灰侧栏：标题 + 收藏 + 最近使用 -->
        <aside class="left" :style="{ width: leftW + 'px' }">
          <div class="left-head">
            <span class="left-title">{{ mode === 'new' ? '选择目录' : mode === 'compose' ? '工作目录' : '切换目录' }}</span>
          </div>
          <div class="left-scroll">
            <div class="grp">收藏</div>
            <div
              v-for="p in S.favorites"
              :key="p"
              class="item fav-item"
              :class="favCls(p)"
              :title="`${p}\n拖动可调整顺序`"
              draggable="true"
              @click="reveal(p, rowFav(p))"
              @dblclick="openNow(p)"
              @contextmenu.prevent.stop="favMenu($event, p)"
              @dragstart="onFavDragStart($event, p)"
              @dragover="onFavDragOver($event, p)"
              @dragleave="onFavDragLeave(p)"
              @drop="onFavDrop"
              @dragend="endFavDrag"
            >
              <Icon name="folder" :size="15" class="i-folder" />
              <span class="grow path">
                <span class="pname ellipsis">{{ dirName(p) }}</span>
                <span v-if="parentPath(p)" class="pparent ellipsis">{{ parentPath(p) }}</span>
              </span>
              <button class="favdel" title="取消收藏" draggable="false" @click.stop="toggleFavorite(p)"><Icon name="close" :size="12" /></button>
            </div>
            <div v-if="!S.favorites.length" class="dim pad">在右侧目录树右键文件夹即可收藏</div>

            <div class="grp recent-head">
              <span class="grow">最近使用</span>
              <button v-if="recent.length" class="clear" title="清空最近使用" @click="clearRecent">清空</button>
            </div>
            <div v-for="r in recent" :key="r.cwd" class="item" :class="{ active: rowAt === rowRecent(r.cwd) }" :title="r.cwd" @click="reveal(r.cwd, rowRecent(r.cwd))" @dblclick="openNow(r.cwd)">
              <Icon name="folder" :size="15" class="i-folder" />
              <span class="grow path">
                <span class="pname ellipsis">{{ dirName(r.cwd) }}</span>
                <span v-if="parentPath(r.cwd)" class="pparent ellipsis">{{ parentPath(r.cwd) }}</span>
              </span>
              <span class="tiny dim">{{ relTime(r.modified) }}</span>
            </div>
            <div v-if="!recent.length" class="dim pad">暂无最近目录</div>
          </div>
        </aside>

        <div class="split" role="separator" aria-orientation="vertical" title="拖动调整宽度，双击恢复" @pointerdown.prevent="startLeftResize" @dblclick="resetLeft" />

        <!-- 右侧内容区：一体化无框路径栏 + 目录树 -->
        <section class="right">
          <div class="top">
            <div class="pathbox">
              <input ref="inputEl" v-model="pathInput" class="path-input mono" placeholder="输入路径回车进入，不存在的会自动创建…" @keydown="onPathKey" @scroll="syncGhostScroll" />
              <div v-if="ghost" ref="ghostEl" class="ghost" aria-hidden="true"><span class="ghost-typed">{{ pathInput }}</span><span class="ghost-rest">{{ ghost }}</span></div>
            </div>
            <button class="btn sm primary pill-btn" :disabled="!current" :title="mode === 'switch' ? '在当前标签打开所选目录' : '在所选目录创建对话'" @click="openCurrent">创建</button>
            <button class="btn sm flat pill-btn" :disabled="!current" title="在新标签中使用所选目录" @click="newTab">新标签</button>
            <button type="button" class="close-btn" title="关闭 (Esc)" aria-label="关闭目录选择" @click="close"><Icon name="close" :size="15" /></button>
          </div>
          <div v-if="error" class="err small">{{ error }}</div>

          <div class="tree" @contextmenu.prevent.stop="treeMenu($event, '')">
            <DirTreeNode
              v-for="r in roots"
              :key="r.path"
              :entry="{ name: r.name, path: r.path, dir: true }"
              :depth="0"
              :selected="current"
              :auto="current"
              :cmd="cmd"
              :ver="ver"
              @pick="pickInTree"
              @open="openNow"
              @menu="treeMenu"
            />
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dirs {
  width: min(960px, 92vw);
  max-width: none;
  height: min(640px, 80vh);
  max-height: 80vh;
}
.main { flex: 1; min-height: 0; display: flex; }
.main.resizing { user-select: none; }

/* 左栏：全高暖灰侧栏，与主应用左侧栏完全同源 */
.left {
  width: 256px;
  flex: none;
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--panel-2);
  border-right: 1px solid var(--line-2);
}
.left-head {
  flex: none;
  height: 52px;
  padding: 0 16px;
  display: flex;
  align-items: center;
}
.left-title { font-size: calc(var(--fs) + 1px); font-weight: 600; color: var(--text); letter-spacing: -0.01em; }
.left-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 0 10px 14px; }

/* 细不可见的拖拽热区，悬停才现浅线 */
.split { flex: none; width: 5px; margin-left: -3px; cursor: col-resize; position: relative; z-index: 3; touch-action: none; }
.split:hover, .resizing .split { background: var(--line); }

.grp { font-size: var(--fs-xs); font-weight: 500; color: var(--text-3); padding: 12px 10px 4px; }
.grp:first-child { padding-top: 2px; }
.recent-head { display: flex; align-items: center; }
.clear { border: 0; background: transparent; padding: 2px 7px; border-radius: var(--r-xs); font-size: var(--fs-xs); line-height: 1.4; color: var(--text-3); cursor: pointer; opacity: 0; transition: opacity 0.12s, background 0.12s, color 0.12s; }
.recent-head:hover .clear, .clear:focus-visible { opacity: 1; }
.clear:hover { color: var(--err); background: var(--hover); }

.item {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 6px 10px;
  margin-bottom: 1px;
  border-radius: var(--r-md);
  cursor: pointer;
  color: var(--text-2);
  transition: background 0.12s ease, color 0.12s ease;
}
.i-folder { color: var(--icon); flex: none; }
.item:hover { background: var(--hover); color: var(--text); }
.item.active { background: var(--active-pill); color: var(--text); }
.item.active .pname { font-weight: 500; }
.path { display: flex; flex-direction: column; min-width: 0; gap: 1px; }
.pname { font-size: var(--fs-sm); font-weight: 400; color: inherit; line-height: 1.35; }
.pparent { font-size: 11px; color: var(--text-3); line-height: 1.25; }

.favdel { flex: none; width: 20px; height: 20px; padding: 0; border: 0; border-radius: var(--r-sm); background: transparent; color: var(--icon); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; opacity: 0; transition: opacity 0.12s, background 0.12s, color 0.12s; }
.item:hover .favdel { opacity: 1; }
.favdel:hover { background: var(--err); color: #fff; }
.fav-item { position: relative; }
.fav-item.dragging { opacity: 0.4; }
.fav-item.drop-before::before, .fav-item.drop-after::after { content: ''; position: absolute; left: 6px; right: 6px; height: 2px; background: var(--text-2); border-radius: 1px; pointer-events: none; }
.fav-item.drop-before::before { top: -1px; }
.fav-item.drop-after::after { bottom: -1px; }

.tiny { font-size: 11px; flex: none; font-variant-numeric: tabular-nums; }
.pad { padding: 4px 10px; font-size: var(--fs-xs); line-height: 1.6; }
.small { font-size: var(--fs-xs); }

/* 右栏：纯净白底 + 一体化无边框路径栏 */
.right { flex: 1; min-width: 0; display: flex; flex-direction: column; background: var(--panel); overflow: hidden; }
.top {
  flex: none;
  height: 52px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 12px 0 18px;
  border-bottom: 1px solid var(--line-2);
}
.pathbox { position: relative; flex: 1; min-width: 0; height: 100%; display: flex; align-items: center; }
.path-input {
  width: 100%;
  height: 100%;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text);
  font-size: var(--fs-sm);
  padding: 0;
}
.path-input::placeholder { color: var(--text-3); font-family: var(--font); }
.ghost { position: absolute; inset: 0; display: flex; align-items: center; font-family: var(--font-code); font-size: var(--fs-sm); white-space: pre; overflow: hidden; pointer-events: none; color: var(--text-3); }
.ghost-typed { visibility: hidden; }

.pill-btn { border-radius: var(--r-pill); height: 30px; padding: 0 13px; flex: none; }
.close-btn {
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--icon);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  transition: background 0.14s ease, color 0.14s ease;
}
.close-btn:hover { background: var(--hover); color: var(--icon-hover); }

.err { padding: 8px 18px 0; color: var(--err); }
.tree { flex: 1; min-height: 0; overflow: auto; padding: 10px 12px 16px; }

@media (max-width: 768px) {
  .dirs { width: 94vw; height: 84vh; }
  .main { flex-direction: column; }
  .left { width: auto !important; flex: none; max-height: 34%; border-right: 0; border-bottom: 1px solid var(--line-2); }
  .left-head { height: 42px; }
  .split { display: none; }
}
</style>
