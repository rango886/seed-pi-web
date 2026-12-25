<script setup>
// 侧栏会话行悬停浮层：展示完整标题、目录、模型、对话次数、时间、状态与文件大小。
import { ref, nextTick, watch } from 'vue';
import { fmtSize, levelName } from '../util.js';

const props = defineProps({
  tip: Object, // null 或 { anchor: DOMRect, session, status }
});

const el = ref(null);
const pos = ref({ x: 0, y: 0, on: false });

function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const p2 = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${p2(d.getMonth() + 1)}/${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

function turnsText(s) {
  if (s.unsaved) return '未保存的新对话';
  const detail = [];
  if (s.userMessages) detail.push(`${s.userMessages} 轮提问`);
  if (s.assistantMessages) detail.push(`${s.assistantMessages} 条回复`);
  if (s.toolCalls) detail.push(`${s.toolCalls} 次工具`);
  if (s.otherEntries) detail.push(`${s.otherEntries} 条其他`);
  if (detail.length) {
    return s.messages != null ? `${detail.join(' · ')}（共 ${s.messages} 条）` : detail.join(' · ');
  }
  return s.messages != null ? `共 ${s.messages} 条` : '';
}

function modelText(s) {
  if (!s.model) return '';
  const lvl = s.thinkingLevel && s.thinkingLevel !== 'off' ? levelName(s.thinkingLevel) : '';
  return lvl ? `${s.model} · ${lvl}` : s.model;
}

function tagsOf(tip) {
  const s = tip.session;
  const out = [];
  if (tip.status?.tip) out.push(tip.status.tip);
  if (s.starred) out.push('已收藏');
  if (s.archived) out.push('已归档');
  if (s.size) out.push(fmtSize(s.size));
  return out;
}

watch(
  () => props.tip,
  async (t) => {
    pos.value = { x: 0, y: 0, on: false };
    if (!t) return;
    await nextTick();
    const box = el.value;
    if (!box || !props.tip) return;
    const a = t.anchor;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = box.offsetWidth;
    const h = box.offsetHeight;
    // 优先贴在侧栏会话行右侧，窄屏放不下则落到条目下方
    let x = a.right + 10;
    let y = a.top - 6;
    if (x + w > vw - 10) {
      x = Math.max(10, Math.min(a.left, vw - w - 10));
      y = a.bottom + 6;
    }
    y = Math.max(10, Math.min(y, vh - h - 10));
    pos.value = { x: Math.round(x), y: Math.round(y), on: true };
  },
);
</script>

<template>
  <Teleport to="body">
    <div v-if="tip" ref="el" class="sess-tip" :class="{ on: pos.on }" :style="{ left: pos.x + 'px', top: pos.y + 'px' }" role="tooltip">
      <div class="tip-title">{{ tip.session.title }}</div>
      <div class="tip-rows">
        <div v-if="tip.session.cwd" class="tip-row">
          <span class="k">目录</span>
          <span class="v mono">{{ tip.session.cwd }}</span>
        </div>
        <div v-if="modelText(tip.session)" class="tip-row">
          <span class="k">模型</span>
          <span class="v">{{ modelText(tip.session) }}</span>
        </div>
        <div v-if="turnsText(tip.session)" class="tip-row">
          <span class="k">对话</span>
          <span class="v">{{ turnsText(tip.session) }}</span>
        </div>
        <div v-if="fmtDate(tip.session.modified)" class="tip-row">
          <span class="k">更新</span>
          <span class="v num">{{ fmtDate(tip.session.modified) }}</span>
        </div>
        <div v-if="tip.session.created && fmtDate(tip.session.created) !== fmtDate(tip.session.modified)" class="tip-row">
          <span class="k">创建</span>
          <span class="v num">{{ fmtDate(tip.session.created) }}</span>
        </div>
      </div>
      <div v-if="tagsOf(tip).length" class="tip-tags">
        <span v-for="tag in tagsOf(tip)" :key="tag" class="tip-tag">{{ tag }}</span>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.sess-tip {
  position: fixed;
  z-index: 68;
  width: min(320px, calc(100vw - 20px));
  padding: 10px 12px;
  border-radius: var(--r-lg);
  background: var(--elev);
  border: 1px solid var(--line);
  box-shadow: var(--shadow-lg);
  color: var(--text-2);
  font-size: var(--fs-xs);
  line-height: 1.5;
  opacity: 0;
  transform: translateX(-3px);
  transition: opacity 0.14s ease, transform 0.16s var(--ease-out);
  pointer-events: none;
}
.sess-tip.on { opacity: 1; transform: none; }
.tip-title {
  color: var(--text);
  font-size: var(--fs-sm);
  font-weight: 500;
  line-height: 1.4;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  overflow: hidden;
  word-break: break-word;
}
.tip-rows {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--line-2);
}
.tip-row { display: flex; align-items: baseline; gap: 10px; }
.k { flex: none; width: 32px; color: var(--text-3); }
.v { flex: 1; min-width: 0; color: var(--text-2); overflow-wrap: anywhere; }
.v.num { font-variant-numeric: tabular-nums; }
.tip-tags { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 8px; padding-top: 7px; border-top: 1px solid var(--line-2); }
.tip-tag { padding: 1px 7px; border-radius: var(--r-pill); background: var(--hover); color: var(--text-2); font-size: 11px; }
@media (prefers-reduced-motion: reduce) {
  .sess-tip { transition: none; }
}
</style>
