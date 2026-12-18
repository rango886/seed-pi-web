<script setup>
import { computed, ref, watch } from 'vue';
import { S, conversationNodes, switchBranch, labelBranch, branchDisabled, restoreBranchSelection, toast } from '../store.js';
import { openMenu } from '../settings.js';
import Icon from './Icon.vue';
import FloatingPanel from './FloatingPanel.vue';

const emit = defineEmits(['jump']);
const query = ref('');
const preparedId = ref(null);
const folded = ref(new Set());
const expandedChains = ref(new Set());
const nodes = computed(() => S.conversation?.nodes || []);
const children = computed(() => {
  const map = new Map();
  for (const n of nodes.value) {
    const p = conversationNodes.value.has(n.parentId) ? n.parentId : null;
    if (!map.has(p)) map.set(p, []);
    map.get(p).push(n);
  }
  return map;
});
const currentId = computed(() => preparedId.value || nodes.value.filter(n => n.active).at(-1)?.id);
const historical = computed(() => S.conversation?.historicalSelection);
const canRestore = computed(() => historical.value?.model && (historical.value.model.provider !== S.state?.model?.provider || historical.value.model.id !== S.state?.model?.id || historical.value.thinkingLevel !== S.state?.thinkingLevel));
const rows = computed(() => {
  const q = query.value.trim().toLowerCase();
  const visible = new Set();
  if (q) for (const n of nodes.value) {
    if (!`${n.label} ${n.text}`.toLowerCase().includes(q)) continue;
    for (let cur = n; cur && !visible.has(cur.id); cur = conversationNodes.value.get(cur.parentId)) visible.add(cur.id);
  }
  const out = [], seen = new Set();
  const stack = [...(children.value.get(null) || [])].reverse().map(n => ({ n, depth: 0 }));
  while (stack.length) {
    const { n, depth } = stack.pop();
    if (seen.has(n.id) || (q && !visible.has(n.id))) continue;
    seen.add(n.id);
    const kids = children.value.get(n.id) || [];
    out.push({ n, depth, kids: kids.length });
    if (!q && folded.value.has(n.id)) continue;
    if (!q && !expandedChains.value.has(n.id)) {
      const chain = [];
      let next = kids;
      const chainSeen = new Set([n.id]);
      while (next.length === 1 && !next[0].label && next[0].versions.length === 1 && !chainSeen.has(next[0].id)) {
        chain.push(next[0]);
        chainSeen.add(next[0].id);
        if (next[0].id === currentId.value) break;
        next = children.value.get(next[0].id) || [];
      }
      if (chain.length > 5) {
        out.push({ chain: n.id, count: chain.length - 1, depth: depth + 1, active: chain.some(it => it.active) });
        stack.push({ n: chain.at(-1), depth: depth + 1 });
        continue;
      }
    }
    for (const child of [...kids].reverse()) stack.push({ n: child, depth: depth + 1 });
  }
  return out;
});
const nodeTitle = n => n.text + (n.label ? ` · ${n.label}` : '');
const canJump = n => S.messages.some(m => m._entryId === n.id);
function jump(n) {
  if (canJump(n)) emit('jump', n.id);
  else toast('这条消息不在当前对话中，可通过右键菜单切换分支', 'info');
}
async function navigate(n) {
  if (branchDisabled.value) return;
  const ok = await switchBranch(n.id, { toId: n.id, prepare: true });
  if (ok) preparedId.value = n.id;
  return ok;
}
function nodeMenu(e, n) {
  openMenu(e.clientX, e.clientY, [
    { label: '切换到这里', icon: 'branching', disabled: branchDisabled.value, run: () => navigate(n) },
    { label: '命名', icon: 'edit', disabled: branchDisabled.value, run: () => labelBranch(n) },
    { label: '跳转到消息', icon: 'down', disabled: !canJump(n), run: () => jump(n) },
  ]);
}
function toggle(id) {
  const s = new Set(folded.value);
  s.has(id) ? s.delete(id) : s.add(id);
  folded.value = s;
}
function expandChain(id) {
  const expanded = new Set(expandedChains.value), seen = new Set();
  for (let cur = conversationNodes.value.get(id); cur && !seen.has(cur.id);) {
    seen.add(cur.id);
    expanded.add(cur.id);
    const next = children.value.get(cur.id) || [];
    cur = next.length === 1 && !next[0].label && next[0].versions.length === 1 ? next[0] : null;
  }
  expandedChains.value = expanded;
}
watch(() => S.conversation?.leafId, () => { preparedId.value = null; });
watch(() => S.agent?.sessionFile, () => { preparedId.value = null; folded.value = new Set(); expandedChains.value = new Set(); });
</script>

<template>
  <FloatingPanel :open="S.branchesOpen" inline title="对话分支" icon="branching" @close="S.branchesOpen = false">
    <template #badge>
      <span v-if="nodes.length" class="cnt">{{ nodes.length }}</span>
    </template>

    <!-- 一体化无边框搜索栏，与 Codex 搜索弹窗一致 -->
    <div class="search">
      <Icon name="search" :size="15" class="sicon" />
      <input v-model="query" aria-label="搜索所有分支" placeholder="搜索问题或分支名称…" />
      <button v-if="query" type="button" class="clear-btn" title="清除" @click="query = ''"><Icon name="close" :size="13" /></button>
    </div>

    <div v-if="canRestore" class="restore">
      <span class="ellipsis grow">此前：{{ historical.model.id }} / {{ historical.thinkingLevel }}</span>
      <button class="btn sm flat restore-btn" :disabled="branchDisabled" @click="restoreBranchSelection">恢复此分支设置</button>
    </div>

    <div class="tree-list">
      <div v-if="!nodes.length" class="empty">{{ S.agentId && !S.conversation ? '暂时无法读取分支，请重新加载 pi' : '还没有对话分支' }}</div>
      <div v-else-if="!rows.length" class="empty">没有匹配的问题</div>
      <template v-for="row in rows" :key="row.chain ? `chain:${row.chain}` : row.n.id">
        <button
          v-if="row.chain"
          class="chain"
          :style="{ paddingLeft: Math.min(row.depth, 10) * 20 + 10 + 'px' }"
          @click="expandChain(row.chain)"
        >
          <span class="arrow"><Icon name="chevron" :size="12" /></span>
          <span>展开后续 {{ row.count }} 轮</span>
        </button>
        <div
          v-else
          class="tree-row"
          :class="{ active: row.n.id === currentId, nested: row.depth > 0 }"
          :style="{ paddingLeft: Math.min(row.depth, 10) * 20 + 10 + 'px', '--depth': Math.min(row.depth, 10) }"
          :data-current="row.n.id === currentId"
          @contextmenu.prevent.stop="nodeMenu($event, row.n)"
        >
          <button
            v-if="row.kids"
            class="fold arrow"
            :class="{ open: !folded.has(row.n.id) }"
            :aria-expanded="!folded.has(row.n.id)"
            :aria-label="folded.has(row.n.id) ? '展开后续' : '折叠后续'"
            @click.stop="toggle(row.n.id)"
          >
            <Icon name="chevron" :size="12" />
          </button>
          <span v-else class="arrow dot-slot" aria-hidden="true"><i class="leaf-dot" /></span>
          <button class="node" :title="nodeTitle(row.n)" @click="jump(row.n)">
            <span class="node-text ellipsis">{{ row.n.text }}</span>
            <span v-if="row.n.label" class="node-label ellipsis" :title="row.n.label">· {{ row.n.label }}</span>
            <small v-if="row.n.id === preparedId" class="status-pill">待发送</small>
            <small v-else-if="row.n.id === currentId" class="status-pill on">当前</small>
            <small v-else-if="!row.kids" class="status-pill">终点</small>
            <small v-else-if="row.n.versions.length > 1" class="status-pill">版本 {{ row.n.versions.indexOf(row.n.id) + 1 }}/{{ row.n.versions.length }}</small>
          </button>
        </div>
      </template>
    </div>
  </FloatingPanel>
</template>

<style scoped>
.cnt { font-size: 11px; background: var(--hover); padding: 0 7px; line-height: 18px; border-radius: var(--r-pill); color: var(--text-3); font-variant-numeric: tabular-nums; }

/* 无边框嵌入式搜索栏 */
.search {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 40px;
  padding: 0 12px 0 14px;
  flex: none;
  border-bottom: 1px solid var(--line-2);
  color: var(--icon);
}
.sicon { flex: none; color: var(--text-3); }
.search input { flex: 1; min-width: 0; border: 0; outline: none; background: transparent; color: var(--text); font-size: var(--fs-sm); }
.search input::placeholder { color: var(--text-3); }
.clear-btn { width: 22px; height: 22px; border: 0; border-radius: var(--r-sm); background: transparent; color: var(--text-3); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; flex: none; }
.clear-btn:hover { background: var(--hover); color: var(--text); }

.restore {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px 6px 14px;
  background: var(--panel-2);
  border-bottom: 1px solid var(--line-2);
  font-size: var(--fs-xs);
  color: var(--text-2);
  flex: none;
}
.restore-btn { height: 24px; padding: 0 10px; border-radius: var(--r-pill); font-size: var(--fs-xs); }

.tree-list { flex: 1; min-height: 80px; overflow: auto; padding: 8px 10px 10px; }
.tree-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  margin-bottom: 1px;
  padding-right: 10px;
  border-radius: var(--r-md);
  color: var(--text-2);
  font-size: var(--fs-sm);
  white-space: nowrap;
  transition: background 0.12s ease, color 0.12s ease;
}
.tree-row.nested::before {
  content: '';
  position: absolute;
  left: calc((var(--depth, 1) - 1) * 20px + 18px);
  top: 2px;
  bottom: 2px;
  width: 1px;
  background: var(--line-2);
  pointer-events: none;
}
.tree-row:hover { background: var(--hover); color: var(--text); }
.tree-row.active { background: var(--active-pill); color: var(--text); font-weight: 500; }

.fold, .node, .chain { border: 0; background: transparent; color: inherit; cursor: pointer; font: inherit; }
.arrow { width: 18px; height: 18px; flex: none; display: inline-flex; align-items: center; justify-content: center; padding: 0; color: var(--text-3); transition: transform 0.15s var(--ease-out); }
.arrow.open { transform: rotate(90deg); }
.leaf-dot { width: 4px; height: 4px; border-radius: 50%; background: var(--text-3); opacity: 0.55; }
.tree-row.active .leaf-dot { background: var(--text); opacity: 0.9; }

.node { flex: 1; display: flex; align-items: center; gap: 6px; min-width: 0; height: 100%; padding: 0; text-align: left; }
.node-text { flex: 0 1 auto; min-width: 0; }
.node-label { flex: 0 0 auto; max-width: 38%; color: var(--text-3); font-size: var(--fs-xs); font-weight: 400; }
.node:focus-visible, .fold:focus-visible, .chain:focus-visible { outline: 2px solid var(--line-strong); outline-offset: -2px; border-radius: var(--r-sm); }

.status-pill {
  flex: none;
  margin-left: auto;
  padding: 1px 7px;
  border-radius: var(--r-pill);
  background: var(--hover);
  color: var(--text-3);
  font-size: 11px;
  font-weight: 400;
  line-height: 1.5;
}
.status-pill.on { background: var(--panel); color: var(--text-2); }

.chain {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 30px;
  margin-bottom: 1px;
  border-radius: var(--r-md);
  text-align: left;
  color: var(--text-3);
  font-size: var(--fs-xs);
  transition: background 0.12s ease, color 0.12s ease;
}
.chain:hover { background: var(--hover); color: var(--text-2); }
.empty { padding: 28px 12px; text-align: center; color: var(--text-3); font-size: var(--fs-sm); }
</style>
