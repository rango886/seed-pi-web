<script setup>
// 统一图标组件：数据来自 Lucide（见 ../icons.js），全站同一套网格、圆角、描边。
import { computed, h } from 'vue';
import { iconNode, strokeFor, SOLID } from '../icons.js';

const props = defineProps({
  name: String,
  size: { type: [Number, String], default: 18 },
  // 线宽（屏幕像素），默认 1.5；个别需要更醒目的地方（比如发送按钮）可以调粗
  weight: { type: Number, default: 1.5 },
});

const children = computed(() => (iconNode(props.name) || []).map(([tag, attrs]) => h(tag, attrs)));
const Shape = () => children.value;
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    :fill="SOLID.has(name) ? 'currentColor' : 'none'"
    stroke="currentColor"
    :stroke-width="strokeFor(size, weight)"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    class="icon"
  >
    <Shape />
  </svg>
</template>

<style scoped>
.icon { flex: none; display: block; }
</style>
