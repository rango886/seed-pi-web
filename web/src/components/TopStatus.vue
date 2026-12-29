<script setup>
// 顶栏右侧的用量状态：简短中文展示，点击统一查看会话详情（不触发压缩）
import { computed } from 'vue';
import { S, showSessionInfo, contextUsage } from '../store.js';

const ctx = contextUsage;
const ctxEmpty = computed(() => (S.stats?.contextEstimate ? '模型窗口未知，无法计算占比' : '暂无可用用量数据'));
const latestCacheHit = computed(() => {
  for (let i = S.messages?.length - 1; i >= 0; i--) {
    const u = S.messages[i]?.role === 'assistant' && S.messages[i].usage;
    if (!u) continue;
    const prompt = (Number(u.input) || 0) + (Number(u.cacheRead) || 0) + (Number(u.cacheWrite) || 0);
    if (prompt > 0) return ((Number(u.cacheRead) || 0) / prompt) * 100;
  }
  return null;
});
const piTok = (n) => (n < 1000 ? String(n) : n < 1e4 ? `${(n / 1000).toFixed(1)}k` : n < 1e6 ? `${Math.round(n / 1000)}k` : n < 1e7 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1e6)}M`);
const items = computed(() => {
  const s = S.stats;
  if (!s) return [];
  const t = s.tokens || {};
  const out = [];
  if (t.input) out.push({ label: '入', value: piTok(t.input), cls: 'p3', title: `累计未命中缓存的输入 ${t.input} tokens（整个会话，所有分支）\n命中缓存的部分计入「读」，两者相加才是总输入` });
  if (t.output) out.push({ label: '出', value: piTok(t.output), cls: 'p3', title: `累计输出 ${t.output} tokens` });
  if (t.cacheRead) out.push({ label: '读', value: piTok(t.cacheRead), cls: 'p3', title: `累计缓存读 ${t.cacheRead} tokens` });
  if (t.cacheWrite) out.push({ label: '写', value: piTok(t.cacheWrite), cls: 'p3', title: `累计缓存写 ${t.cacheWrite} tokens` });
  const hit = latestCacheHit.value ?? s.latestCacheHitRate;
  if ((t.cacheRead > 0 || t.cacheWrite > 0) && hit != null) out.push({ label: '命中', value: `${hit.toFixed(1)}%`, cls: 'p2', title: '最近一次请求的缓存命中率：缓存读 ÷ 该次请求的全部输入' });
  if (s.cost) out.push({ label: '费', value: `$${s.cost.toFixed(3)}`, cls: 'p1', title: '整个会话累计花费（所有分支），点击查看会话详情' });
  const win = ctx.value?.contextWindow ?? S.state?.model?.contextWindow ?? 0;
  const p = ctx.value?.percent;
  out.push({
    label: '上下文',
    value: `${Number.isFinite(p) ? p.toFixed(1) + '%' : '?'}/${piTok(win)}`,
    cls: p > 90 ? 'danger' : p > 70 ? 'warn' : '',
    title: ctx.value?.tokens != null ? `当前上下文 ${ctx.value.tokens} / ${win} tokens，点击查看会话详情` : `${ctxEmpty.value}，点击查看会话详情`,
  });
  return out;
});
</script>

<template>
  <div v-if="items.length" class="tstat" title="点击查看会话详情" @click="showSessionInfo()">
    <span v-for="(it, i) in items" :key="i" class="it" :class="it.cls" :title="it.title">
      <span class="lbl">{{ it.label }}</span><span class="num">{{ it.value }}</span>
    </span>
  </div>
</template>

<style scoped>
.tstat {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  height: 28px;
  padding: 0 9px;
  border-radius: var(--r-sm);
  font-size: 12px;
  color: var(--text-3);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease;
}
.it {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
}
.tstat:hover { background: var(--hover); color: var(--text-2); }
.tstat:hover .it { color: var(--text); }
.it.warn, .tstat:hover .it.warn { color: var(--warn); }
.it.danger, .tstat:hover .it.danger { color: var(--err); }
@container topbar (max-width: 960px) { .p3 { display: none; } }
@container topbar (max-width: 740px) { .p2 { display: none; } }
@container topbar (max-width: 540px) { .p1 { display: none; } }
</style>
