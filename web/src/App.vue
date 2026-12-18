<script setup>
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue';
import { S, closeTab, closeAllTabs, pickSession, pickModel, stop, newSession, newTempSession, toggleTerminal, openTerminal, termTab, termIdOf, openBranches, openDirPicker, toast } from './store.js';
import { view, toggleSide, openMenu, togglePanel, UI } from './settings.js';
import { mainMenu, openModelMenu } from './menus.js';
import SidePanel from './components/SidePanel.vue';
import RightPanel from './components/RightPanel.vue';
import ChatView from './components/ChatView.vue';
import FileViewer from './components/FileViewer.vue';
import DiffViewer from './components/DiffViewer.vue';
import { useGitRefresh, diffNames, B } from './git.js';
import TerminalPanel from './components/TerminalPanel.vue';
import Dialogs from './components/Dialogs.vue';
import Lightbox from './components/Lightbox.vue';
import Picker from './components/Picker.vue';
import DirPicker from './components/DirPicker.vue';
import SessionSearchModal from './components/SessionSearchModal.vue';
import Toasts from './components/Toasts.vue';
import Settings from './components/Settings.vue';
import ContextMenu from './components/ContextMenu.vue';
import Icon from './components/Icon.vue';
import DirectoryMenu from './components/DirectoryMenu.vue';
import TopStatus from './components/TopStatus.vue';

useGitRefresh();
const sideW = ref(Number(localStorage.getItem('seed-pi-web-side-w')) || 268);
const dragging = ref(false);

function drag(e) {
  const start = e.clientX;
  const init = sideW.value;
  dragging.value = true;
  const move = (ev) => (sideW.value = Math.max(220, Math.min(480, init + ev.clientX - start)));
  const up = () => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    document.body.style.cursor = '';
    dragging.value = false;
    localStorage.setItem('seed-pi-web-side-w', sideW.value);
  };
  document.body.style.cursor = 'col-resize';
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
}

/* 顶部标签页：对话 + 打开的文件 + 终端 */
const tabsEl = ref(null);
watch(() => view.panel, (panel) => { if (panel) S.branchesOpen = false; });
const inTerm = computed(() => !!termIdOf(S.activeTab));
const hasTabs = computed(() => S.tabs.length > 0 || S.terms.length > 0);
function onTabsWheel(e) {
  const el = e.currentTarget;
  if (!e.deltaY || el.scrollWidth <= el.clientWidth + 1) return;
  el.scrollLeft += e.deltaY;
  e.preventDefault();
}
watch(
  () => [S.activeTab, S.tabs.length, S.terms.length],
  () => nextTick(() => tabsEl.value?.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })),
);
function tabMenu(e, key) {
  openMenu(e.clientX, e.clientY, [
    { label: '关闭', icon: 'close', run: () => closeTab(key) },
    { label: '关闭其他标签页', run: () => closeAllTabs(key) },
    { label: '关闭全部标签页', icon: 'closeall', run: () => closeAllTabs() },
    ...(S.info.terminal ? ['-', { label: '新终端', icon: 'terminal', run: () => openTerminal() }] : []),
  ]);
}

const sideOpen = computed(() => (view.mobile ? view.drawer : view.side));
const cwdText = computed(() => {
  if (!view.mobile || !S.cwd) return S.cwd;
  return S.cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || S.cwd;
});
const branch = computed(() => (B.name && B.cwd === S.cwd ? B.name : ''));
function copyCwd() {
  if (!S.cwd) return;
  navigator.clipboard.writeText(S.cwd).then(() => toast('已复制路径', 'success', 1500));
}
function cwdMenu(e) {
  if (!S.cwd) return;
  const r = e.currentTarget.getBoundingClientRect();
  openMenu(r.left, r.bottom + 6, [
    { label: '复制路径', icon: 'copy', run: copyCwd },
    { label: '在文件面板中查看', icon: 'folder', run: () => view.panel !== 'files' && togglePanel('files') },
    S.info.terminal && { label: '在此目录开终端', icon: 'terminal', run: () => openTerminal() },
  ].filter(Boolean));
}

const topEl = ref(null);
const compact = ref(false);
let roTop;
onMounted(() => {
  roTop = new ResizeObserver(([e]) => (compact.value = e.contentRect.width < 560));
  if (topEl.value) roTop.observe(topEl.value);
});
onUnmounted(() => roTop?.disconnect());

function moreMenu(e) {
  const r = e.currentTarget.getBoundingClientRect();
  openMenu(r.right, r.bottom + 6, mainMenu({ compact: compact.value }));
}

function onKey(e) {
  if (view.lightbox) return;
  const mod = e.ctrlKey || e.metaKey;
  const inTerm = !!e.target.closest?.('.xterm');
  if (mod && e.key === ',') {
    e.preventDefault();
    view.settingsOpen = !view.settingsOpen;
    return;
  }
  if (mod && e.key.toLowerCase() === 'k' && !e.shiftKey && !inTerm) {
    e.preventDefault();
    view.searchOpen = !view.searchOpen;
    return;
  }
  if (e.altKey && !mod && e.code === 'KeyN' && !inTerm) {
    e.preventDefault();
    if (e.shiftKey) openDirPicker('new');
    else newSession();
    return;
  }
  if (e.altKey && !mod && !e.shiftKey && e.code === 'KeyT' && !inTerm && UI.tempShow) {
    e.preventDefault();
    newTempSession();
    return;
  }
  if (e.key === 'Escape') {
    if (view.menu) return e.preventDefault(), (view.menu = null);
    if (view.searchOpen) return e.preventDefault(), (view.searchOpen = false);
    if (view.settingsOpen) return e.preventDefault(), (view.settingsOpen = false);
    if (S.branchesOpen) return e.preventDefault(), (S.branchesOpen = false);
    if (view.drawer) return e.preventDefault(), (view.drawer = false);
    if (view.panel && !S.picker && !S.dialogs.length) return e.preventDefault(), (view.panel = null);
  }
  if (mod && e.key === '`') {
    e.preventDefault();
    if (S.info.terminal) toggleTerminal();
  } else if (inTerm) {
    return;
  } else if (mod && e.key.toLowerCase() === 'e' && !e.shiftKey) {
    e.preventDefault();
    togglePanel('files');
  } else if (mod && e.key.toLowerCase() === 'p' && !e.shiftKey) {
    e.preventDefault();
    pickSession();
  } else if (mod && e.key.toLowerCase() === 'l') {
    e.preventDefault();
    if ((S.agentId || S.lazy) && !S.agentExited) view.menu === 'model' ? (view.menu = null) : openModelMenu();
    else pickModel();
  } else if (mod && e.key.toLowerCase() === 'b') {
    e.preventDefault();
    toggleSide();
  } else if (e.key === 'Escape' && !S.picker && !S.dialogs.length && !S.dirPicker && (S.running || S.bashLive)) {
    e.preventDefault();
    stop();
  }
}

let touch = null;
function onTouchStart(e) {
  if (!view.mobile || e.touches.length !== 1) return;
  const t = e.touches[0];
  touch = { x: t.clientX, y: t.clientY, edge: t.clientX < 24, inSide: !!e.target.closest('.side-wrap') };
}
function onTouchEnd(e) {
  if (!touch) return;
  const t = e.changedTouches[0];
  const dx = t.clientX - touch.x;
  const dy = Math.abs(t.clientY - touch.y);
  if (dy < 60) {
    if (touch.edge && !view.drawer && dx > 60) view.drawer = true;
    else if (view.drawer && dx < -60) view.drawer = false;
  }
  touch = null;
}

onMounted(() => window.addEventListener('keydown', onKey));
onUnmounted(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <div class="app" :class="{ mobile: view.mobile, dragging }" @touchstart.passive="onTouchStart" @touchend.passive="onTouchEnd">
    <div v-if="view.mobile" class="mask" :class="{ show: view.drawer }" @click="view.drawer = false" />
    <div class="side-wrap" :class="{ open: sideOpen }" :style="view.mobile ? null : { width: (view.side ? sideW : 0) + 'px' }">
      <SidePanel :style="view.mobile ? null : { width: sideW + 'px' }" />
    </div>
    <div v-if="!view.mobile && view.side" class="split-v" @mousedown.prevent="drag($event)" />

    <div class="center">
      <div class="top-stack" :class="{ fade: S.activeTab === 'chat' }">
        <header ref="topEl" class="top">
          <template v-if="!sideOpen || view.mobile">
            <button class="ib" title="侧栏 (Ctrl+B)" @click="toggleSide(true)"><Icon name="sidebar" :size="16" /></button>
            <button class="ib" title="新会话 (Alt+N)" @click="newSession"><Icon name="newchat" :size="16" /></button>
            <DirectoryMenu variant="icon" />
            <button class="ib" title="搜索对话 (Ctrl+K)" @click="view.searchOpen = true"><Icon name="search" :size="16" /></button>
          </template>
          <span
            v-if="S.cwd"
            class="cwd ellipsis"
            :title="S.cwd + (branch ? '\nGit 分支：' + branch : '') + '\n点击复制路径，右键更多操作'"
            @click="copyCwd"
            @contextmenu.prevent.stop="cwdMenu"
          >
            <span dir="ltr">{{ cwdText }}<template v-if="branch"> ({{ branch }})</template></span>
          </span>
          <span class="grow" />
          <TopStatus v-if="UI.topStatus" />
          <template v-if="!compact">
            <button class="ib panel-btn" :class="{ on: view.panel === 'files' }" title="文件 (Ctrl+E)" @click="togglePanel('files')"><Icon name="folder" :size="16" /></button>
            <button v-if="S.info.terminal" class="ib" :class="{ on: inTerm }" title="终端 (Ctrl+`)" @click="toggleTerminal"><Icon name="terminal" :size="16" /></button>
          </template>
          <button class="ib panel-btn" :class="{ on: S.branchesOpen }" title="对话分支 (/tree)" @click="S.branchesOpen ? S.branchesOpen = false : openBranches()"><Icon name="branching" :size="16" /></button>
          <button class="ib" title="更多" @click.stop="moreMenu"><Icon name="more" :size="16" /></button>
        </header>

        <div v-if="hasTabs" class="tabbar">
          <div ref="tabsEl" class="tabs" @wheel="onTabsWheel">
            <div class="tab" :class="{ active: S.activeTab === 'chat' }" @click="S.activeTab = 'chat'">
              <span v-if="S.running" class="spin" /><Icon v-else name="chat" :size="14" />对话
            </div>
            <div
              v-for="t in S.tabs"
              :key="t.id"
              class="tab"
              :class="{ active: S.activeTab === t.id }"
              :title="t.path + (t.diff ? ' · ' + diffNames[t.mode] : '')"
              @click="S.activeTab = t.id"
              @mousedown.middle.prevent="closeTab(t.id)"
              @contextmenu.prevent.stop="tabMenu($event, t.id)"
            >
              <Icon name="file" :size="14" />
              <span class="ellipsis">{{ t.label || t.name }}<template v-if="t.diff"> · {{ diffNames[t.mode] }}</template></span>
              <span class="x" title="关闭" @click.stop="closeTab(t.id)"><Icon name="close" :size="11" /></span>
            </div>
            <div
              v-for="t in S.terms"
              :key="t.id"
              class="tab"
              :class="{ active: S.activeTab === termTab(t.id) }"
              :title="t.cwd"
              @click="S.activeTab = termTab(t.id)"
              @mousedown.middle.prevent="closeTab(termTab(t.id))"
              @contextmenu.prevent.stop="tabMenu($event, termTab(t.id))"
            >
              <Icon name="terminal" :size="14" />
              <span class="ellipsis">{{ t.title }}</span>
              <span class="x" title="关闭" @click.stop="closeTab(termTab(t.id))"><Icon name="close" :size="11" /></span>
            </div>
            <div v-if="S.info.terminal" class="tab add" title="在当前目录开新终端" @click="openTerminal()"><Icon name="plus" :size="14" /></div>
          </div>
          <button class="tab-close-all" title="关闭全部标签页" @click="closeAllTabs()"><Icon name="close" :size="14" /></button>
        </div>
      </div>

      <ChatView v-show="S.activeTab === 'chat'" />
      <component :is="t.diff ? DiffViewer : FileViewer" v-for="t in S.tabs" v-show="S.activeTab === t.id" :key="t.id" :tab="t" :active="S.activeTab === t.id" />
      <TerminalPanel v-if="S.info.terminal" v-show="inTerm" />
      <RightPanel />
    </div>

    <Dialogs />
    <Lightbox />
    <Picker />
    <DirPicker />
    <SessionSearchModal />
    <Toasts />
    <Settings />
    <ContextMenu />
  </div>
</template>

<style scoped>
.app { --top-height: 46px; height: 100%; display: flex; min-height: 0; }
.center { flex: 1; min-width: 0; display: flex; flex-direction: column; background: var(--chat-bg); position: relative; }

/* 侧栏 */
.side-wrap { flex: none; overflow: hidden; display: flex; transition: width 0.22s var(--ease-out); border-right: 1px solid var(--line); }
.side-wrap:not(.open) { border-right: 0; }
.side-wrap > * { flex: none; height: 100%; }
.dragging .side-wrap { transition: none; }
.split-v { width: 5px; margin-left: -3px; cursor: col-resize; flex: none; position: relative; z-index: 15; }
.split-v:hover { background: var(--line); }
.mobile .side-wrap { position: fixed; z-index: 45; top: 0; bottom: 0; left: 0; width: min(300px, 86vw); transform: translateX(-100%); transition: transform 0.24s var(--ease-out); border-right: 0; box-shadow: var(--shadow-lg); }
.mobile .side-wrap > * { width: 100%; }
.mobile .side-wrap.open { transform: none; }
.mobile .side-wrap:not(.open) { box-shadow: none; }
.mask { position: fixed; inset: 0; z-index: 44; background: var(--mask-bg); opacity: 0; pointer-events: none; transition: opacity 0.22s ease; }
.mask.show { opacity: 1; pointer-events: auto; }

/* 顶部区域：去掉生硬边框，对话页底部以渐变自然过渡 */
.top-stack { position: relative; z-index: 12; flex: none; background: var(--chat-bg); }
.top-stack.fade::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: 100%;
  height: 28px;
  pointer-events: none;
  /* 多段缓动渐变：起点贴合顶栏底色，尾部柔和收尾，避免线性渐变的生硬边缘 */
  background: linear-gradient(
    to bottom,
    var(--chat-bg) 0,
    color-mix(in srgb, var(--chat-bg) 86%, transparent) 18%,
    color-mix(in srgb, var(--chat-bg) 66%, transparent) 36%,
    color-mix(in srgb, var(--chat-bg) 44%, transparent) 54%,
    color-mix(in srgb, var(--chat-bg) 24%, transparent) 71%,
    color-mix(in srgb, var(--chat-bg) 9%, transparent) 86%,
    transparent 100%
  );
}
.top {
  container: topbar / inline-size;
  min-height: var(--top-height);
  flex: none;
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 6px 10px 6px 12px;
  background: var(--chat-bg);
}
.top > .grow { flex: 1; min-width: 8px; }
.cwd {
  min-width: 0;
  flex: 0 1 auto;
  direction: rtl;
  padding: 4px 8px;
  border-radius: var(--r-sm);
  font-size: var(--fs-sm);
  font-weight: 500;
  color: var(--text-2);
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease;
}
.cwd:hover { background: var(--hover); color: var(--text); }

.ib {
  width: 28px;
  height: 28px;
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
.ib.on { color: var(--text); background: var(--active-pill); }
.ib:disabled { opacity: 0.4; pointer-events: none; }
</style>
