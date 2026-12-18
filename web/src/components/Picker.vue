<script setup>
import { ref, computed, watch, nextTick } from 'vue';
import { S } from '../store.js';
import Icon from './Icon.vue';

// 通用的“可搜索列表”弹窗：选模型、选会话、选分叉点（对齐 Codex 命令面板样式）
const q = ref('');
const sel = ref(0);
const input = ref(null);
const listEl = ref(null);

const items = computed(() => {
  const p = S.picker;
  if (!p) return [];
  const words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
  return p.items.filter((it) => {
    const s = `${it.label} ${it.detail || ''}`.toLowerCase();
    return words.every((w) => s.includes(w));
  });
});

watch(
  () => S.picker,
  (p) => {
    if (!p) return;
    q.value = '';
    const cur = p.items.findIndex((i) => i.current);
    sel.value = Math.max(0, cur);
    nextTick(() => {
      input.value?.focus();
      scrollSel();
    });
  },
);
watch(q, () => (sel.value = 0));

function scrollSel() {
  nextTick(() => listEl.value?.children[sel.value]?.scrollIntoView({ block: 'nearest' }));
}
function choose(it) {
  const p = S.picker;
  S.picker = null;
  if (it) p.onPick(it.value);
}
function onKey(e) {
  const n = items.value.length;
  if (e.key === 'Escape') return e.preventDefault(), e.stopPropagation(), (S.picker = null);
  if (!n) return;
  if (e.key === 'ArrowDown') e.preventDefault(), (sel.value = (sel.value + 1) % n), scrollSel();
  else if (e.key === 'ArrowUp') e.preventDefault(), (sel.value = (sel.value - 1 + n) % n), scrollSel();
  else if (e.key === 'Enter') e.preventDefault(), choose(items.value[sel.value]);
}
</script>

<template>
  <div v-if="S.picker" class="modal-mask" @mousedown.self="S.picker = null">
    <div class="modal picker">
      <div class="picker-head">
        <input ref="input" v-model="q" class="picker-input" :placeholder="`${S.picker.title}…`" @keydown="onKey" />
        <button type="button" class="close-btn" title="关闭 (Esc)" @click="S.picker = null"><Icon name="close" :size="15" /></button>
      </div>
      <p v-if="S.picker.hint" class="hint dim">{{ S.picker.hint }}</p>
      <div ref="listEl" class="list">
        <div
          v-for="(it, i) in items"
          :key="i"
          class="sel"
          :class="{ active: i === sel }"
          @mouseenter="sel = i"
          @click="choose(it)"
        >
          <span class="cur"><Icon v-if="it.current" name="check" :size="14" /></span>
          <span class="ellipsis grow">{{ it.label }}</span>
          <span v-if="it.detail" class="dim small">{{ it.detail }}</span>
        </div>
        <div v-if="!items.length" class="dim empty">没有匹配的项目</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.picker { width: min(620px, 92vw); }
.picker-head { display: flex; align-items: center; gap: 8px; height: 52px; padding: 0 14px 0 20px; border-bottom: 1px solid var(--line-2); flex: none; }
.picker-input { flex: 1; min-width: 0; border: 0; outline: none; background: transparent; color: var(--text); font-size: calc(var(--fs) + 1px); }
.picker-input::placeholder { color: var(--text-3); }
.close-btn { width: 28px; height: 28px; border: 0; border-radius: var(--r-sm); background: transparent; color: var(--icon); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; flex: none; }
.close-btn:hover { background: var(--hover); color: var(--icon-hover); }
.hint { margin: 0; padding: 10px 20px 2px; font-size: var(--fs-xs); line-height: var(--lh); }
.list { max-height: 54vh; overflow: auto; padding: 8px 10px 10px; }
.sel { min-height: 36px; padding: 0 10px; font-size: var(--fs-sm); }
.cur { width: 16px; color: var(--text-2); flex: none; display: inline-flex; align-items: center; justify-content: center; }
.small { font-size: var(--fs-xs); white-space: nowrap; }
.empty { padding: 28px 12px; text-align: center; font-size: var(--fs-sm); }
</style>
