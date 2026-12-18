<script setup>
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue';
import Icon from './Icon.vue';

const props = defineProps({ mode: String, settings: Object });
const menuLabel = '排序与显示';
const sortOptions = [
  { value: 'time', label: '最新' },
  { value: 'time-asc', label: '最早' },
  { value: 'name', label: '名称 A→Z' },
  { value: 'name-desc', label: '名称 Z→A' },
];
const emit = defineEmits(['change', 'mode-change', 'sort-change']);
const trigger = ref(null);
const panel = ref(null);
const opened = ref(false);
const position = ref({});

const sections = computed(() => [
  {
    label: '会话范围',
    key: 'mode',
    kind: 'seg',
    options: [
      { value: 'all', label: '全部目录' },
      { value: 'dir', label: '当前目录' },
      { value: 'fav', label: '收藏目录' },
    ],
  },
  {
    label: '显示分组',
    toggle: true,
    kind: 'list',
    options: [
      { key: 'showStarred', label: '收藏' },
      { key: 'showRecent', label: props.mode !== 'dir' && props.settings?.layout === 'group' ? '项目' : '最近' },
    ],
  },
  {
    label: '会话排序',
    key: 'sort',
    kind: 'grid',
    sorting: true,
    options: sortOptions,
  },
  ...(props.mode === 'dir'
    ? []
    : [
        {
          label: '文件夹排序',
          key: 'folderSort',
          kind: 'grid',
          sorting: true,
          options: [...sortOptions, { value: 'custom', label: '自定义' }],
        },
      ]),
  {
    label: '归档筛选',
    key: 'archive',
    kind: 'seg',
    options: [
      { value: 'active', label: '未归档' },
      { value: 'archived', label: '已归档' },
      { value: 'all', label: '全部' },
    ],
  },
  {
    label: '收藏筛选',
    key: 'star',
    kind: 'seg',
    options: [
      { value: 'all', label: '全部' },
      { value: 'starred', label: '仅已收藏' },
    ],
  },
  ...(props.mode === 'dir'
    ? []
    : [
        {
          label: '列表布局',
          key: 'layout',
          kind: 'seg',
          options: [
            { value: 'flat', label: '平铺' },
            { value: 'group', label: '按目录' },
          ],
        },
        {
          label: '目录名称',
          key: 'dirLabel',
          kind: 'seg',
          options: [
            { value: 'name', label: '文件夹名' },
            { value: 'path', label: '完整路径' },
          ],
        },
      ]),
  {
    label: '会话信息',
    toggle: true,
    kind: 'list',
    options: [
      { key: 'showCount', label: '显示消息条数' },
      { key: 'showTime', label: '显示更新时间' },
      ...(props.mode === 'dir' ? [] : [{ key: 'showPath', label: '显示目录路径' }]),
    ],
  },
]);

const checked = (section, option) =>
  section.key === 'mode'
    ? props.mode === option.value
    : section.toggle
      ? !!props.settings[option.key]
      : props.settings[section.key] === option.value;

function choose(section, option) {
  if (section.key === 'mode') {
    emit('mode-change', option.value);
    close(true);
    return;
  }
  const patch = section.toggle ? { [option.key]: !props.settings[option.key] } : { [section.key]: option.value };
  if (section.sorting) emit('sort-change', patch);
  else emit('change', patch);
}

function close(focus = false) {
  opened.value = false;
  if (focus) trigger.value?.focus();
}

async function open(last = false) {
  opened.value = true;
  await nextTick();
  if (!opened.value || !panel.value || !trigger.value) return;
  const r = trigger.value.getBoundingClientRect();
  const menu = panel.value;
  const below = window.innerHeight - r.bottom - 12;
  const above = r.top - 12;
  const up = below < menu.offsetHeight && above > below;
  const left = Math.max(8, Math.min(r.left, window.innerWidth - menu.offsetWidth - 8));
  position.value = {
    left: left + 'px',
    top: (up ? Math.max(8, r.top - Math.min(menu.offsetHeight, above) - 6) : r.bottom + 6) + 'px',
    maxHeight: Math.max(120, up ? above : below) + 'px',
  };
  const buttons = [...menu.querySelectorAll('button')];
  (last ? buttons.at(-1) : menu.querySelector('[aria-checked="true"]') || buttons[0])?.focus();
}

function keydown(e) {
  if (e.key === 'Escape' || e.key === 'Tab') {
    e.preventDefault();
    e.stopPropagation();
    close(true);
  } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
    e.preventDefault();
    const buttons = [...panel.value.querySelectorAll('button')];
    const current = buttons.indexOf(document.activeElement);
    const index =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? buttons.length - 1
          : (current + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[index]?.focus();
  }
}

function outside(e) {
  if (opened.value && !panel.value?.contains(e.target) && !trigger.value?.contains(e.target)) close();
}
const dismiss = () => close();
watch(() => props.mode, dismiss);
onMounted(() => {
  document.addEventListener('pointerdown', outside, true);
  window.addEventListener('resize', dismiss);
  window.addEventListener('blur', dismiss);
});
onUnmounted(() => {
  document.removeEventListener('pointerdown', outside, true);
  window.removeEventListener('resize', dismiss);
  window.removeEventListener('blur', dismiss);
});
</script>

<template>
  <button
    ref="trigger"
    type="button"
    class="display-trigger"
    :class="{ on: opened }"
    title="过滤、排序与显示设置"
    :aria-label="menuLabel"
    aria-haspopup="menu"
    :aria-expanded="opened"
    @click="opened ? close() : open()"
    @keydown.down.prevent="open()"
    @keydown.up.prevent="open(true)"
  >
    <Icon name="filter" :size="16" />
  </button>
  <Teleport to="body">
    <div
      v-if="opened"
      ref="panel"
      class="display-menu"
      :style="position"
      role="menu"
      :aria-label="menuLabel"
      @keydown="keydown"
      @contextmenu.prevent.stop
    >
      <div v-for="section in sections" :key="section.label" class="section" role="group" :aria-label="section.label">
        <div class="section-label">{{ section.label }}</div>
        <div v-if="section.kind === 'seg'" class="seg-row">
          <button
            v-for="option in section.options"
            :key="option.value"
            type="button"
            class="seg-opt"
            :class="{ current: checked(section, option) }"
            role="menuitemradio"
            :aria-checked="checked(section, option)"
            @click="choose(section, option)"
          >
            {{ option.label }}
          </button>
        </div>
        <div v-else-if="section.kind === 'grid'" class="pill-wrap">
          <button
            v-for="option in section.options"
            :key="option.value"
            type="button"
            class="pill-opt"
            :class="{ current: checked(section, option) }"
            role="menuitemradio"
            :aria-checked="checked(section, option)"
            @click="choose(section, option)"
          >
            {{ option.label }}
          </button>
        </div>
        <div v-else class="list-wrap">
          <button
            v-for="option in section.options"
            :key="option.key"
            type="button"
            class="option"
            :class="{ current: checked(section, option) }"
            role="menuitemcheckbox"
            :aria-checked="checked(section, option)"
            @click="choose(section, option)"
          >
            <span>{{ option.label }}</span>
            <Icon v-if="checked(section, option)" name="check" :size="14" class="chk" />
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.display-trigger {
  width: 28px;
  height: 28px;
  padding: 0;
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
.display-trigger:hover, .display-trigger.on { background: var(--hover); color: var(--icon-hover); }
.display-trigger:focus-visible { outline: 2px solid var(--line-strong); outline-offset: 1px; }

.display-menu {
  position: fixed;
  z-index: 75;
  width: 248px;
  max-width: calc(100vw - 16px);
  overflow-y: auto;
  padding: 8px;
  background: var(--elev);
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  box-shadow: var(--shadow-lg);
  color: var(--text);
  font-size: var(--fs-sm);
  animation: pop 0.14s var(--ease-out);
}
.section + .section { border-top: 1px solid var(--line-2); margin-top: 8px; padding-top: 8px; }
.section-label { padding: 0 4px 6px; color: var(--text-3); font-size: var(--fs-xs); font-weight: 500; }

.seg-row {
  display: flex;
  gap: 2px;
  padding: 2px;
  border-radius: var(--r-sm);
  background: var(--hover);
}
.seg-opt {
  flex: 1;
  min-width: 0;
  height: 26px;
  padding: 0 6px;
  border: 0;
  border-radius: calc(var(--r-sm) - 2px);
  background: transparent;
  color: var(--text-2);
  font-size: var(--fs-xs);
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.12s ease, color 0.12s ease, box-shadow 0.12s ease;
}
.seg-opt:hover { color: var(--text); }
.seg-opt.current { background: var(--panel); color: var(--text); box-shadow: var(--shadow-sm); }

.pill-wrap { display: flex; flex-wrap: wrap; gap: 4px; }
.pill-opt {
  height: 26px;
  padding: 0 9px;
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text-2);
  font-size: var(--fs-xs);
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease;
}
.pill-opt:hover { background: var(--hover); color: var(--text); }
.pill-opt.current { background: var(--active-pill); color: var(--text); font-weight: 500; }

.list-wrap { display: flex; flex-direction: column; gap: 1px; }
.option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  height: 30px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text-2);
  text-align: left;
  cursor: pointer;
  font-size: var(--fs-xs);
  transition: background 0.12s ease, color 0.12s ease;
}
.option:hover, .option:focus-visible { background: var(--hover); color: var(--text); outline: none; }
.option.current { color: var(--text); font-weight: 500; background: transparent; }
.chk { color: var(--text-2); }
</style>
