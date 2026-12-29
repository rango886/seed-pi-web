<script setup>
import { ref, computed, onMounted, onUnmounted, nextTick, watch } from 'vue';
import { S, openDirPicker, restartExited, viewer } from '../store.js';
import MessageItem from './MessageItem.vue';
import WelcomeResources from './WelcomeResources.vue';
import Composer from './Composer.vue';
import ConversationBranches from './ConversationBranches.vue';
import ChatOutline from './ChatOutline.vue';
import { UI, view, openLightbox } from '../settings.js';
import Icon from './Icon.vue';
import { splitAttachments } from '../util.js';
import { deferChatMedia } from '../lazy-media.js';

const scroller = ref(null);
const inner = ref(null);
const dockEl = ref(null);
const dockH = ref(0); // 悬浮输入区的真实高度：对话内容底部要留出这么多，最后一条才不会被挡住
const sbw = ref(0); // 滚动条占的宽度：输入框那栏也要让出同样宽度，两边才对得齐
const INITIAL_TAIL = 40; // 长会话切进来先只挂载末尾这一段，往上滚再无感补齐前面的历史
const LOAD_STEP = 40;
const LOAD_THRESHOLD = 600;
const renderStart = ref(Math.max(0, S.messages.length - INITIAL_TAIL));
const startIndex = computed(() => Math.min(renderStart.value, S.messages.length));
const visibleMessages = computed(() => (startIndex.value > 0 ? S.messages.slice(startIndex.value) : S.messages));
let loadingMore = false;
let stick = true;
const away = ref(false); // 离底部比较远时显示回到底部按钮
const shortcutsOpen = ref(false);

// CSS 缩放 SVG 时浏览器可能直接按 64px 栅格化。先生成 8 倍位图，后续新对话复用。
let piBitmap;
const vPiMark = {
  async mounted(button) {
    piBitmap ??= renderPiBitmap().catch(() => null);
    const url = await piBitmap;
    if (url) button.style.setProperty('--pi-image', `url("${url}")`);
  },
};
async function renderPiBitmap() {
  const image = new Image();
  image.src = '/pi.svg';
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL();
}

// π 图标的“招呼”动画只放给第一次见面的人看：点开过快捷键就写进 localStorage，之后 π 回归静态。
const welcomeSeen = ref((() => { try { return localStorage.getItem('seed-pi-web-welcome-seen') === '1'; } catch { return false; } })());
watch(shortcutsOpen, (open) => {
  if (!open || welcomeSeen.value) return;
  welcomeSeen.value = true;
  try { localStorage.setItem('seed-pi-web-welcome-seen', '1'); } catch {}
});
let ro, roDock;
// 会话切换时的渐出/渐入动画状态：idle | out | entering | in
const fadePhase = ref('idle');
let fadeRaf = 0;
let fadeTimer = null;
function clearFadeTimers() {
  if (fadeRaf) cancelAnimationFrame(fadeRaf);
  fadeRaf = 0;
  clearTimeout(fadeTimer);
  fadeTimer = null;
}
function triggerFadeIn() {
  clearFadeTimers();
  fadePhase.value = 'entering';
  // 双 rAF 确保浏览器先提交 fade-entering 的初始透明度，再在下一帧启动渐入过渡
  fadeRaf = requestAnimationFrame(() => {
    fadeRaf = requestAnimationFrame(() => {
      fadeRaf = 0;
      if (fadePhase.value !== 'entering') return;
      fadePhase.value = 'in';
      fadeTimer = setTimeout(() => {
        fadeTimer = null;
        if (fadePhase.value === 'in') fadePhase.value = 'idle';
      }, 220);
    });
  });
}
watch(
  () => !!S.switching,
  (switching) => {
    if (switching) {
      clearFadeTimers();
      fadePhase.value = 'out';
    } else if (fadePhase.value === 'out') {
      fadePhase.value = 'in';
      fadeTimer = setTimeout(() => {
        fadeTimer = null;
        if (fadePhase.value === 'in') fadePhase.value = 'idle';
      }, 220);
    }
  },
);
onUnmounted(clearFadeTimers);

/** 离底部还剩多少像素 */
function gapOf() {
  const el = scroller.value;
  return el ? el.scrollHeight - el.scrollTop - el.clientHeight : 0;
}
/** 只重算“回到底部”按钮要不要显示。内容一变短（新建会话、切到短会话），scrollTop 会被浏览器
 *  静静夹到有效范围里，这个夹不一定伴随 scroll 事件，光靠 onScroll 会把按钮留在屏幕上 */
function syncAway() {
  away.value = gapOf() > 400;
}
function onScroll() {
  const el = scroller.value;
  const gap = gapOf();
  stick = gap < 40;
  away.value = gap > 400;
  if (el && renderStart.value > 0 && !loadingMore && el.scrollTop < LOAD_THRESHOLD) loadMore();
}
async function loadMore(step = LOAD_STEP) {
  if (renderStart.value <= 0 || loadingMore) return;
  const el = scroller.value;
  if (!el) return;
  loadingMore = true;
  const messagesRef = S.messages;
  const prevHeight = el.scrollHeight;
  const prevTop = el.scrollTop;
  renderStart.value = Math.max(0, renderStart.value - step);
  await nextTick();
  if (S.messages === messagesRef && scroller.value === el) {
    const delta = el.scrollHeight - prevHeight;
    if (delta > 0) el.scrollTop = prevTop + delta;
    syncAway();
  }
  loadingMore = false;
}
function fillViewport() {
  const el = scroller.value;
  if (!el || renderStart.value <= 0 || loadingMore) return;
  if (el.scrollHeight <= el.clientHeight + 120) loadMore();
}
async function ensureMessageKey(k) {
  const idx = S.messages.findIndex((m) => String(m._k) === String(k));
  if (idx < 0 || idx >= renderStart.value) return;
  renderStart.value = Math.max(0, idx - 8);
  await nextTick();
}
const jumpBottom = () => {
  stick = true;
  scroller.value?.scrollTo({ top: scroller.value.scrollHeight, behavior: 'smooth' });
};
const toBottom = () => {
  const el = scroller.value;
  // nextTick 排队后用户可能已经手动滚走了，执行时再检查，不能用排队时的 stick。
  if (el && stick && !(shortcutsOpen.value && !S.messages.length)) el.scrollTop = el.scrollHeight;
};
const onOutlineJump = () => (stick = false); // 从大纲跳走了，内容再变高也别拽回底部
// Home / End：消息始终按真实高度布局，一次跳转即可，不在后续帧覆盖手动滚动。
function jumpTo(top) {
  const el = scroller.value;
  if (!el) return;
  stick = !top;
  if (top && renderStart.value > 0) {
    renderStart.value = 0;
    nextTick(() => {
      if (scroller.value && !stick) scroller.value.scrollTop = 0;
      syncAway();
    });
    return;
  }
  el.scrollTop = top ? 0 : el.scrollHeight;
}
function onKey(e) {
  if (e.key !== 'Home' && e.key !== 'End') return;
  if (S.activeTab !== 'chat' || e.altKey || e.shiftKey || e.defaultPrevented) return;
  if (S.picker || S.dialogs.length || S.dirPicker || view.settingsOpen || view.menu || view.lightbox) return;
  const t = e.target;
  if (t.closest?.('.xterm')) return;
  if (t.closest?.('input, textarea, select, [contenteditable]')) {
    // 输入框里：没字时 Home/End 直接滚对话；有字时 Home/End 留给光标，Ctrl+Home/End 滚对话
    if (!t.classList?.contains('ta')) return;
    if (t.value && !(e.ctrlKey || e.metaKey)) return;
  }
  e.preventDefault();
  jumpTo(e.key === 'Home');
}
onMounted(() => window.addEventListener('keydown', onKey));
onUnmounted(() => window.removeEventListener('keydown', onKey));
onMounted(() => {
  // 内容变高时，如果用户本来就在底部，就跟着滚到底；顺便重新量一次滚动条宽度
  ro = new ResizeObserver(() => {
    measureSb();
    stick && toBottom();
    syncAway(); // 先决定要不要跟到底，再看一眼距离：内容变短时按钮该自己消失
  });
  ro.observe(inner.value);
  measureSb();
});
function measureSb() {
  const el = scroller.value;
  if (el) sbw.value = el.offsetWidth - el.clientWidth;
}
onUnmounted(() => ro?.disconnect());
// 输入区高度会变（插话队列、扩展面板、展开状态信息、输入框变高），跟着量
onMounted(() => {
  roDock = new ResizeObserver(() => (dockH.value = dockEl.value?.offsetHeight || 0));
  if (dockEl.value) roDock.observe(dockEl.value);
});
onUnmounted(() => roDock?.disconnect());
// 后台标签页里 ResizeObserver 可能不触发，再用事件计数兜底
watch(
  () => S.tick,
  () => stick && nextTick(toBottom),
);
function flashEl(el) {
  if (!el?.classList) return;
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
  clearTimeout(el._flashT);
  el._flashT = setTimeout(() => el.classList.remove('flash'), 1600);
}
function findJumpMessageIndex(jump) {
  if (!jump) return -1;
  if (jump.toolCallId) {
    const idx = S.messages.findIndex(
      (m) => Array.isArray(m.content) && m.content.some((b) => b?.type === 'toolCall' && b.id === jump.toolCallId),
    );
    if (idx >= 0) return idx;
  }
  if (jump.entryId) {
    const idx = S.messages.findIndex((m) => m._entryId === jump.entryId);
    if (idx >= 0) return idx;
  }
  return -1;
}
function queryJumpTarget(sc, jump) {
  if (!sc || !jump) return null;
  if (jump.toolCallId) {
    const t = sc.querySelector?.(`[data-tool-id="${CSS.escape(jump.toolCallId)}"]`);
    if (t) return t;
  }
  if (jump.entryId) {
    const el = sc.querySelector?.(`[data-entry="${CSS.escape(jump.entryId)}"]`);
    if (el) {
      if (jump.heading) {
        const h = el.querySelector?.(`[data-heading-slug="${CSS.escape(jump.heading)}"]`);
        if (h) return h;
      }
      return el.closest?.('.mw') || el;
    }
  }
  return null;
}
async function applyPendingJump(jump, { smooth = true } = {}) {
  const sc = scroller.value;
  if (!sc || !jump) return false;
  const idx = findJumpMessageIndex(jump);
  if (idx < 0) {
    if (Array.isArray(S.toasts)) {
      const id = Date.now() + Math.random();
      S.toasts.push({ id, text: '该匹配内容位于历史分支或已压缩上下文中', kind: 'info' });
      setTimeout(() => { S.toasts = S.toasts.filter((x) => x.id !== id); }, 3500);
    }
    return false;
  }
  if (idx < renderStart.value) {
    renderStart.value = Math.max(0, idx - 8);
    await nextTick();
  }
  const el = queryJumpTarget(sc, jump);
  if (!el) return false;
  stick = false;
  const top = el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop - 20;
  if (smooth) sc.scrollTo({ top, behavior: 'smooth' });
  else sc.scrollTop = top;
  flashEl(el);
  syncAway();
  return true;
}
// 换会话时回到底部。看 S.messages 是不是整个换了一份：新建会话、打开历史、重新载入都算，
// 不像 sessionFile 那样在两种“还没写过盘的新会话”之间切换时一点不变
watch(
  () => S.messages,
  () => {
    loadingMore = false;
    const tailStart = Math.max(0, S.messages.length - INITIAL_TAIL);
    const jump = S.branchJump;
    S.branchJump = null;
    if (jump) {
      const old = jump.fromId && scroller.value?.querySelector(`[data-entry="${CSS.escape(jump.fromId)}"]`);
      const offset = old ? old.getBoundingClientRect().top - scroller.value.getBoundingClientRect().top : 12;
      if (!jump.bottom && jump.toId) {
        const idx = S.messages.findIndex((m) => m._entryId === jump.toId);
        renderStart.value = idx >= 0 ? Math.min(tailStart, Math.max(0, idx - 8)) : tailStart;
      } else {
        renderStart.value = tailStart;
      }
      stick = !!jump.bottom;
      nextTick(() => {
        if (jump.bottom) toBottom();
        else jumpEntry(jump.toId, offset);
        syncAway();
      });
      return;
    }
    const pending = S.pendingJump;
    if (pending) {
      S.pendingJump = null;
      const idx = findJumpMessageIndex(pending);
      deferChatMedia();
      renderStart.value = idx >= 0 ? Math.min(tailStart, Math.max(0, idx - 8)) : tailStart;
      stick = idx < 0;
      away.value = false;
      fadePhase.value = 'entering';
      nextTick(async () => {
        if (idx >= 0) {
          await applyPendingJump(pending, { smooth: false });
        } else {
          await applyPendingJump(pending, { smooth: false });
          toBottom();
          syncAway();
          fillViewport();
        }
        triggerFadeIn();
      });
      return;
    }
    deferChatMedia();
    renderStart.value = tailStart;
    stick = true;
    away.value = false;
    fadePhase.value = 'entering';
    nextTick(() => {
      toBottom();
      syncAway();
      fillViewport();
      triggerFadeIn();
    });
  },
);
watch(
  () => S.pendingJump?.nonce,
  (nonce) => {
    if (!nonce || S.switching) return;
    const pending = S.pendingJump;
    if (!pending) return;
    S.pendingJump = null;
    nextTick(() => applyPendingJump(pending, { smooth: true }));
  },
);
async function jumpEntry(id, offset = 12) {
  const sc = scroller.value;
  if (!sc || !id) return;
  let el = sc.querySelector(`[data-entry="${CSS.escape(id)}"]`);
  if (!el) {
    const idx = S.messages.findIndex((m) => m._entryId === id);
    if (idx >= 0 && idx < renderStart.value) {
      renderStart.value = Math.max(0, idx - 8);
      await nextTick();
      el = sc.querySelector(`[data-entry="${CSS.escape(id)}"]`);
    }
  }
  if (!el) return;
  stick = false;
  sc.scrollTop += el.getBoundingClientRect().top - sc.getBoundingClientRect().top - offset;
  syncAway();
}

// 点对话里的图片：全屏看大图，左右能翻这个会话里的所有图片（markdown 的图和用户发的图都算）
function openImg(img) {
  const all = [...(scroller.value?.querySelectorAll('.md img, .imgs img') || [])].filter(
    (el) => !el.classList?.contains('lazy-error') && (!el.complete || el.naturalWidth > 0),
  );
  const i = all.indexOf(img);
  if (i < 0) return;
  openLightbox(
    all.map((el) => ({ src: el.dataset?.lazySrc || el.currentSrc || el.src, alt: el.alt || el.title || '' })),
    i,
  );
}

// 点对话里的图片看大图；代码块的“复制”、文件链接由 md-actions.js 统一处理
function onClick(e) {
  const img = e.target.closest?.('img');
  if (img) {
    e.preventDefault(); // 图片外面包着链接时只开灯箱，不跳走
    openImg(img);
  }
}

const widgetsAbove = computed(() => Object.entries(S.widgets).filter(([, w]) => w.placement !== 'belowEditor'));
const widgetsBelow = computed(() => Object.entries(S.widgets).filter(([, w]) => w.placement === 'belowEditor'));
// 排队里的消息不显示附件块原文，只标一下带了几个附件
const qText = (t) => {
  const { text, attachments } = splitAttachments(t);
  return (attachments.length ? `[${attachments.length} 个附件] ` : '') + text.trim();
};
const queued = computed(() => [...S.queue.steering.map((t) => ['插话', qText(t)]), ...S.queue.followUp.map((t) => ['排队', qText(t)])]);
const model = computed(() => S.state?.model);

// 与实际按键处理一致；发送 / 换行提示随设置切换，局部快捷键标明使用场景。
const shortcutGroups = computed(() => [
  { title: '输入与发送', rows: [
    [UI.sendKey === 'ctrlEnter' ? 'Ctrl+Enter' : 'Enter', '发送 / 运行中插话'],
    [UI.sendKey === 'ctrlEnter' ? 'Enter' : 'Shift+Enter', '换行'],
    ['Alt+Enter', '排队发送'],
    ['/', '命令菜单'],
    ['!', '执行 shell'],
    ['!!', '执行 shell（不进上下文）'],
    ['@', '引用文件'],
    ['Ctrl+V', '粘贴文件'],
    ['↑ / ↓', '历史输入（输入框为空时）'],
  ] },
  { title: '会话与界面', rows: [
    ['Alt+N', '当前目录新建'],
    ['Alt+T', '临时对话'],
    ['Alt+Shift+N', '选择目录新建'],
    ['Ctrl+K', '搜索对话'],
    ['Ctrl+P', '切换会话'],
    ['Ctrl+L', '切换模型'],
    ['Ctrl+B', '显示 / 隐藏会话侧栏'],
    ['Ctrl+E', '显示 / 隐藏文件侧栏'],
    ['Ctrl+`', '终端 / 对话'],
    ['Ctrl+,', '界面设置'],
    ['Esc', '关闭浮层 / 停止运行'],
  ] },
  { title: '对话与消息编辑', rows: [
    ['Home / End', '对话首尾（输入框为空时）'],
    ['Ctrl+Home / Ctrl+End', '对话首尾（输入文字时）'],
    ['Ctrl+Enter', '发送编辑后的消息'],
    ['Esc', '取消消息编辑'],
  ] },
  { title: '菜单与目录窗口', rows: [
    ['↑ / ↓', '选择菜单项'],
    ['Enter', '确认选择'],
    ['Tab', '补全命令 / 进入引用目录'],
    ['Esc', '关闭菜单'],
    ['Enter', '进入路径 / 创建目录'],
    ['Tab / →', '接受路径补全'],
    ['Home / End', '快捷菜单首项 / 末项'],
  ] },
  { title: '调整高度（先聚焦分隔条）', rows: [
    ['↑ / ↓', '调整输入框 / 文件面板高度'],
    ['Home / End', '最小 / 最大高度'],
  ] },
  { title: '图片查看', rows: [
    ['← / →', '上一张 / 下一张'],
    ['+ / =', '放大'],
    ['−', '缩小'],
    ['0', '还原缩放'],
    ['Esc', '关闭图片'],
  ] },
]);
</script>

<template>
  <div class="chat">
    <div ref="scroller" class="scroll" :class="{ welcoming: !S.messages.length && !S.agentExited }" tabindex="-1" @scroll="onScroll" @click="onClick">
      <div ref="inner" class="inner" :class="'fade-' + fadePhase" :style="{ paddingBottom: dockH ? dockH + 8 + 'px' : null }">
        <div v-if="S.detached" class="banner detach">
          <div class="row">
            <b class="warn">这个会话原来的目录已经不存在了</b>
            <span class="dim ellipsis">{{ S.detached.cwd }}</span>
            <div class="grow" />
            <button class="btn" @click="openDirPicker('new')">选个新目录继续聊…</button>
          </div>
          <div class="detach-hint">现在只能看历史。换到一个新目录后会在那里开一个<b>新会话</b>（原来的对话还在这份历史里，随时能再打开看）。</div>
        </div>

        <div v-if="S.agentExited" class="banner">
          <div class="row">
            <b class="err">pi 进程已退出</b>
            <span class="dim">（退出码 {{ S.agentExited.code ?? '?' }}）</span>
            <div class="grow" />
            <button class="btn" @click="restartExited">重新启动</button>
          </div>
          <pre v-if="S.agentExited.stderr" class="stderr">{{ S.agentExited.stderr }}</pre>
        </div>

        <div v-if="!S.messages.length && !S.agentExited" class="welcome">
          <button type="button" class="big" v-pi-mark :class="{ idle: !welcomeSeen }" :aria-expanded="shortcutsOpen" aria-controls="welcome-shortcuts" :aria-label="shortcutsOpen ? '收起快捷键' : '显示快捷键'" :title="shortcutsOpen ? '收起快捷键' : '显示快捷键'" @click="shortcutsOpen = !shortcutsOpen"></button>
          <div class="wtitle">有什么可以帮你</div>
          <WelcomeResources v-if="S.agent && !S.agent.saved && !S.detached" v-show="!shortcutsOpen" />
          <div v-if="shortcutsOpen" id="welcome-shortcuts" class="tips">
            <section v-for="group in shortcutGroups" :key="group.title" class="tip-group">
              <h3>{{ group.title }}</h3>
              <div v-for="[key, label] in group.rows" :key="key + label" class="tip">
                <span>{{ label }}</span><kbd>{{ key }}</kbd>
              </div>
            </section>
          </div>
        </div>

        <div v-if="startIndex > 0" class="load-older">
          <button type="button" class="load-older-btn" @click="loadMore()">
            向上滚动或点击加载更早的消息（还有 {{ startIndex }} 条）
          </button>
        </div>

        <div
          v-for="(m, i) in visibleMessages"
          :key="m._k"
          class="mw"
          :class="{
            // 连着好几个助手消息（一次回复里做了好几步工具）算同一条，中间不要留整段间距
            tight: startIndex + i > 0 && m.role === 'assistant' && S.messages[startIndex + i - 1]?.role === 'assistant',
          }"
        >
          <MessageItem :m="m" />
        </div>

        <!-- 工作中 / 重试 / 压缩：先文字，后三个跳动的点当省略号；左端跟正文（.ai-bubble 的 --pad-x）对齐 -->
        <div v-if="S.running || S.compacting || S.retry" class="working">
          <span v-if="S.retry">第 {{ S.retry.attempt }}/{{ S.retry.maxAttempts }} 次重试：{{ S.retry.errorMessage }}</span>
          <span v-else-if="S.compacting">正在压缩上下文…</span>
          <span v-else>工作中</span>
          <span class="typing"><i /><i /><i /></span>
          <span v-if="viewer" class="dim">· 另一个窗口在操作</span>
        </div>
      </div>
    </div>

    <ChatOutline v-if="!S.branchesOpen" :scroller="scroller" :ensure-visible="ensureMessageKey" :style="{ '--sb': sbw + 'px' }" @jump="onOutlineJump" />

    <!-- 输入区背后的淡出遮罩：只铺在对话区内部（不溢出到侧栏），也让出右侧滚动条 -->
    <div class="dock-fade" :style="{ height: dockH ? dockH + 36 + 'px' : null, right: sbw / 2 + 'px' }" />

    <div ref="dockEl" class="dock" :style="{ '--sb': sbw + 'px' }">
      <Transition name="tb">
        <button v-show="away" class="tobottom" title="回到底部" @click="jumpBottom"><Icon name="down" :size="16" /></button>
      </Transition>
      <div v-for="[k, w] in widgetsAbove" :key="k" class="widget">
        <div v-for="(l, i) in w.lines" :key="i">{{ l }}</div>
      </div>
      <div v-if="queued.length" class="queue">
        <div v-for="([kind, t], i) in queued" :key="i" class="qitem">
          <span class="tag">{{ kind }}</span><span class="ellipsis">{{ t }}</span>
        </div>
      </div>
      <ConversationBranches @jump="jumpEntry" />
      <Composer />
      <div v-for="[k, w] in widgetsBelow" :key="k" class="widget">
        <div v-for="(l, i) in w.lines" :key="i">{{ l }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.chat { --gut: calc(var(--sp5) + 48px); position: relative; flex: 1; display: flex; flex-direction: column; min-height: 0; background: var(--chat-bg); }
/* 对话铺满整个区域，输入区悬在它上面：对话能从输入框底下滚过去 */
.scroll { position: absolute; inset: 0; overflow-y: auto; outline: none; scrollbar-gutter: stable both-edges; }
.inner { padding: var(--sp5) var(--gut) var(--sp4); max-width: calc(var(--chat-w) + 2 * var(--gut)); margin: 0 auto; }
/* 滚动定位前后只改变透明度，保持正文和滚动范围不动。 */
.inner.fade-out { opacity: 0; transition: opacity 0.11s ease-out; }
.inner.fade-entering { opacity: 0; transition: none; }
.inner.fade-in { opacity: 1; transition: opacity 0.18s cubic-bezier(0.22, 1, 0.36, 1); }
.scroll.welcoming { display: flex; flex-direction: column; }
.welcoming .inner { width: 100%; flex: 1 0 auto; display: flex; flex-direction: column; }
.welcome { flex: 1; text-align: center; padding: 32px 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; }
.welcome .big {
  border: 0; padding: 0; cursor: pointer;
  width: 64px; height: 64px; border-radius: 25%;
  background: #fff;
  --pi-shadow: 0 0 0 1px var(--line-2), 0 6px 16px rgb(0 0 0 / 10%), var(--shadow);
  box-shadow: var(--pi-shadow);
  margin-bottom: 10px; position: relative; overflow: hidden;
  transition: transform 0.16s var(--ease-out);
}
.welcome .big::before {
  content: ''; position: absolute; inset: 0;
  background: var(--pi-image, url('/pi.svg')) center / contain no-repeat;
}
@media (resolution < 2dppx) {
  .welcome .big::before { filter: blur(0.48px); }
}
.wtitle { font-size: calc(var(--fs) + 6px); font-weight: 600; color: var(--text); }
.welcome .big:focus-visible { outline: 2px solid var(--line-strong); outline-offset: 4px; }
/* 首次见面时 π 的待机动画：克制的微幅浮动与柔和单色光晕 */
.welcome .big.idle { animation: pi-bob 3.2s ease-in-out infinite, pi-glow 3.2s ease-in-out infinite, pi-tilt 3.6s ease-in-out infinite; }
.welcome .big.idle:hover { animation-play-state: paused, running, running; }
.welcome .big.idle::after { content: ''; position: absolute; top: -30%; bottom: -30%; left: -70%; width: 45%; background: linear-gradient(105deg, transparent, color-mix(in srgb, var(--primary-fg) 28%, transparent), transparent); transform: skewX(-18deg); animation: pi-shine 3.6s ease-in-out infinite; }
@keyframes pi-bob { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-6px); } }
@keyframes pi-glow { 0%, 100% { box-shadow: var(--pi-shadow); } 50% { box-shadow: var(--pi-shadow), 0 0 0 8px var(--hover); } }
@keyframes pi-tilt { 0%, 58%, 94%, 100% { rotate: 0deg; } 66% { rotate: -10deg; } 76% { rotate: 9deg; } 86% { rotate: -4deg; } }
@keyframes pi-shine { 0%, 52%, 100% { left: -70%; } 74% { left: 130%; } }
.welcome .big:not(.idle):hover { transform: scale(1.04); }
.welcome .big:active { animation: none; transform: scale(0.95); }
@media (prefers-reduced-motion: reduce) {
  .welcome .big.idle, .welcome .big.idle::after { animation: none; }
  .inner.fade-out, .inner.fade-entering, .inner.fade-in { opacity: 1; transition: none; }
}
.tips { width: 100%; max-width: 780px; margin-top: 28px; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 24px 32px; font-size: var(--fs-sm); color: var(--text-2); text-align: left; }
.tip-group { min-width: 0; }
.tip-group h3 { margin: 0 0 10px; color: var(--text-3); font-size: var(--fs-xs); font-weight: 500; }
.tip { display: grid; grid-template-columns: minmax(0, 1fr) max-content; align-items: baseline; gap: 12px; padding: 4px 0; }
kbd { font-family: var(--font-code); font-size: var(--fs-xs); color: var(--text-3); text-align: right; white-space: nowrap; }
/* “工作中 + 跳动的点”：不要气泡底（GitHub 主题里气泡色和正文底一个色，只衬出一块阴影框，很脏），
   就是一行灰字配一个会动的省略号；左内边距跟正文一样，两边的字能对齐 */
.working { display: flex; align-items: center; gap: 6px; padding: 6px var(--pad-x); color: var(--text-2); font-size: var(--fs-sm); }
.typing { display: inline-flex; gap: 4px; align-items: center; }
.typing i { width: 6px; height: 6px; border-radius: 50%; background: var(--text-3); animation: bounce 1.2s infinite; }
.typing i:nth-child(2) { animation-delay: 0.15s; }
.typing i:nth-child(3) { animation-delay: 0.3s; }
@keyframes bounce { 0%, 60%, 100% { transform: translateY(0); opacity: 0.5; } 30% { transform: translateY(-4px); opacity: 1; } }
.banner { border: 1px solid color-mix(in srgb, var(--err) 40%, transparent); background: var(--err-bg); padding: 12px 16px; margin: 6px 0 16px; border-radius: var(--r-md); }
.stderr { margin: 8px 0 0; max-height: 200px; overflow: auto; font-size: var(--fs-sm); white-space: pre-wrap; font-family: var(--font-code); }
.detach { border-color: color-mix(in srgb, var(--warn) 40%, transparent); background: color-mix(in srgb, var(--warn) 10%, var(--panel)); }
.detach-hint { margin-top: 6px; font-size: var(--fs-xs); color: var(--text-2); line-height: 1.7; }
/* 消息必须始终参与真实布局。content-visibility 的估算高度会在滚动时改变滚动范围，
   与浏览器滚动锚定、自动跟随底部叠加后，长回复可能出现滚动回跳、无法继续下滚。 */
/* 连续的助手消息：上一条的尾巴里本来就带着 24px 的段间距，这里退回去，只留消息内部那种 8px */
.load-older { display: flex; justify-content: center; margin: 0 0 var(--sp4); overflow-anchor: none; }
.load-older-btn { border: 1px solid var(--line); background: var(--panel); color: var(--text-2); font-size: var(--fs-xs); padding: 6px 14px; border-radius: var(--r-pill); cursor: pointer; }
.load-older-btn:hover { color: var(--text); border-color: var(--text-3); }
.mw.tight { margin-top: calc(var(--sp2) - var(--sp5)); }
/* 从右侧大纲或全文搜索跳过来的目标：统一的柔和淡色洗底（不挤压排版、不改原本圆角） */
.mw.flash :deep(.msg.ai),
:deep(.tool-execution.flash) { position: relative; isolation: isolate; }
.mw.flash :deep(.msg.ai)::before,
:deep(.tool-execution.flash)::before {
  content: '';
  position: absolute;
  inset: -8px -2px;
  border-radius: var(--r-md);
  pointer-events: none;
  z-index: -1;
  animation: jump-wash 1.5s var(--ease-out) forwards;
}
:deep(.tool-execution.flash)::before { inset: -2px 0; }
.mw.flash :deep(.me-bubble) { animation: jump-wash-bubble 1.5s var(--ease-out); }
.mw.flash :deep(.card) { animation: jump-wash-card 1.5s var(--ease-out); }
.mw.flash :deep(.sys-pill) { animation: jump-wash-pill 1.5s var(--ease-out); }
@keyframes jump-wash {
  0%, 28% { background: color-mix(in srgb, var(--hl-number) 10%, transparent); }
  100% { background: transparent; }
}
@keyframes jump-wash-bubble {
  0%, 28% { background-color: color-mix(in srgb, var(--hl-number) 14%, var(--bubble-me)); }
  100% { background-color: var(--bubble-me); }
}
@keyframes jump-wash-card {
  0%, 28% {
    background-color: color-mix(in srgb, var(--hl-number) 10%, var(--panel));
    border-color: color-mix(in srgb, var(--hl-number) 36%, var(--line));
  }
  100% {
    background-color: var(--panel);
    border-color: var(--line);
  }
}
@keyframes jump-wash-pill {
  0%, 28% { background-color: color-mix(in srgb, var(--hl-number) 16%, var(--hover)); }
  100% { background-color: var(--hover); }
}
/* 回到底部：对齐 Codex 圆形悬浮小按钮 */
.tobottom {
  position: absolute;
  left: 50%;
  top: -46px;
  transform: translateX(-50%);
  width: 34px;
  height: 34px;
  border-radius: var(--r-pill);
  border: 1px solid var(--line);
  background: var(--elev);
  color: var(--icon);
  box-shadow: var(--shadow);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 5;
  transition: background 0.14s ease, color 0.14s ease, transform 0.14s var(--ease-out);
}
.tobottom:hover { background: var(--panel); color: var(--text); }
.tb-enter-active, .tb-leave-active { transition: opacity 0.16s ease, transform 0.16s var(--ease-out); }
.tb-enter-from, .tb-leave-to { opacity: 0; transform: translate(-50%, 6px) scale(0.92); }
/* 输入区底部柔和渐变遮罩：消息滚动到底部时自然淡入输入框下方 */
.dock {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  max-width: calc(var(--chat-w) + 2 * var(--gut) + var(--sb, 0px));
  margin: 0 auto;
  padding: 0 calc(var(--gut) - 14px + var(--sb, 0px) / 2) calc(var(--sp4) + 6px);
  pointer-events: none;
}
/* 缓动曲线式多段渐变：避免线性渐变在起止处的“折痕”，过渡更自然 */
.dock-fade {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 140px;
  pointer-events: none;
  background: linear-gradient(
    to top,
    var(--chat-bg) 0,
    var(--chat-bg) 42%,
    color-mix(in srgb, var(--chat-bg) 94%, transparent) 52%,
    color-mix(in srgb, var(--chat-bg) 82%, transparent) 62%,
    color-mix(in srgb, var(--chat-bg) 64%, transparent) 72%,
    color-mix(in srgb, var(--chat-bg) 42%, transparent) 81%,
    color-mix(in srgb, var(--chat-bg) 22%, transparent) 89%,
    color-mix(in srgb, var(--chat-bg) 7%, transparent) 95%,
    transparent 100%
  );
}
.dock > * { position: relative; z-index: 1; }
.dock > .widget, .dock > .queue, .dock > .tobottom { pointer-events: auto; }
.widget { background: var(--panel-2); border: 1px solid var(--line); border-radius: var(--r-md); padding: 8px 12px; margin-bottom: 8px; white-space: pre-wrap; font-size: var(--fs-sm); font-family: var(--font-code); }
.queue { display: flex; flex-direction: column; gap: 4px; margin-bottom: 8px; }
.qitem { display: flex; align-items: center; gap: 8px; font-size: var(--fs-sm); background: var(--panel); border: 1px dashed var(--line); border-radius: var(--r-md); padding: 6px 10px; color: var(--text-2); }
.tag { background: var(--active-pill); color: var(--text-2); padding: 0 8px; border-radius: var(--r-pill); flex: none; font-size: var(--fs-xs); line-height: 20px; font-weight: 500; }

/* 和桌面规则放在同一个 scoped 样式块，避免移动端变量被更高优先级的桌面规则覆盖。 */
@media (max-width: 768px) {
  .chat { --gut: 16px; --pad-x: 10px; }
  .scroll { scrollbar-gutter: auto; }
  .chat .inner { padding: 14px var(--gut) 12px; max-width: none; }
  .chat .dock { padding: 0 calc(var(--gut) - 6px) max(8px, env(safe-area-inset-bottom)); max-width: none; }
  .chat .tips { grid-template-columns: minmax(0, 1fr); gap: 20px; }
}
</style>
