<script setup>
import { computed, ref, watch } from 'vue';
import { http } from '../api.js';
import { S, openFile } from '../store.js';
import Icon from './Icon.vue';

const categories = [
  { key: 'context', title: 'Context', icon: 'doc' },
  { key: 'skills', title: 'Skills', icon: 'skills' },
  { key: 'extensions', title: 'Extensions', icon: 'extensions' },
];
const limit = 4;
const resources = ref(null);
const expanded = ref('');
const failed = ref(false);

// 同名的 AGENTS.md 用上级目录区分；Skill 用声明的名字，避免标签全叫 SKILL.md。
const groups = computed(() => categories.map(group => {
  const items = resources.value?.[group.key] || [];
  const counts = new Map();
  for (const item of items) counts.set(item.name, (counts.get(item.name) || 0) + 1);
  return { ...group, items: items.map(({ name, path }) => ({
    path, label: counts.get(name) > 1 ? path.split(/[\\/]/).slice(-2).join('/') : name,
  })) };
}));

function openItems(items, event) {
  const background = event.ctrlKey || event.metaKey || event.button === 1;
  items.forEach(({ path, label }, i) => openFile(path, { label, background: background || i > 0 }));
}

// 切换目录或在原目录再建一个草稿时，丢弃上一次的结果。
watch([() => S.cwd, () => S.lazy || S.agentId], async ([cwd], _, onCleanup) => {
  let stale = false;
  onCleanup(() => { stale = true; });
  resources.value = null;
  expanded.value = '';
  failed.value = false;
  try {
    const data = await http.get(`/api/resources?cwd=${encodeURIComponent(cwd)}`);
    if (!stale) resources.value = data;
  } catch {
    if (!stale) failed.value = true;
  }
}, { immediate: true });
</script>

<template>
  <section class="resources" aria-label="本地资源预览" :aria-busy="!resources && !failed">
    <div v-if="failed" class="unavailable">资源预览暂不可用</div>
    <div v-else v-for="{ key, title, icon, items } in groups" :key="key" class="group">
      <button type="button" class="category" :disabled="!items.length"
        :title="items.length ? `在标签页中打开全部 ${title}（${items.length}）` : undefined"
        @click="openItems(items, $event)" @auxclick.middle.prevent="openItems(items, $event)">
        <Icon :name="icon" :size="16" />{{ title }}
      </button>
      <div class="entries">
        <span v-if="!items.length" class="empty">{{ resources ? '暂无' : '…' }}</span>
        <button v-for="item in expanded === key ? items : items.slice(0, limit)" :key="item.path"
          type="button" class="resource ellipsis" :title="item.path"
          @click="openItems([item], $event)" @auxclick.middle.prevent="openItems([item], $event)">{{ item.label }}</button>
        <button v-if="items.length > limit" type="button" class="more" :aria-expanded="expanded === key"
          :aria-label="(expanded === key ? '收起' : '展开全部') + title" @click="expanded = expanded === key ? '' : key">
          {{ expanded === key ? '收起' : `+${items.length - limit}` }}
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.resources { container-type: inline-size; width: min(100%, 520px); margin-top: 20px; text-align: left; font-size: var(--fs-sm); color: var(--text-2); }
.group { display: grid; grid-template-columns: 8.5em minmax(0, 1fr); align-items: start; gap: 8px; padding: 9px 0; }
.group + .group { border-top: 1px solid var(--line-2); }
button { border: 0; background: transparent; color: inherit; border-radius: var(--r-sm); padding: 5px 8px; line-height: 1.5; transition: background 0.14s ease, color 0.14s ease; }
button:enabled { cursor: pointer; }
button:enabled:hover { background: var(--hover); color: var(--text); }
button:enabled:active { background: var(--active); }
button:focus-visible { outline: 2px solid var(--line-strong); outline-offset: 1px; }
.category { display: inline-flex; justify-self: start; align-items: center; gap: 8px; font-weight: 500; }
.entries { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; max-height: 24vh; overflow-y: auto; }
.resource { max-width: 100%; color: var(--text); background: var(--panel-2); }
.resource:enabled:hover { background: var(--active-pill); }
.empty, .more { padding: 5px 8px; line-height: 1.5; color: var(--text-3); }
.unavailable { text-align: center; color: var(--text-3); line-height: 96px; }
@container (max-width: 390px) {
  .group { grid-template-columns: minmax(0, 1fr); gap: 2px; }
  .entries { padding-left: 4px; }
}
</style>
