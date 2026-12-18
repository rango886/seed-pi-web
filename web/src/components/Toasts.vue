<script setup>
import { S } from '../store.js';
import Icon from './Icon.vue';

function dismiss(id) {
  S.toasts = S.toasts.filter((t) => t.id !== id);
}
</script>

<template>
  <TransitionGroup name="notice" tag="div" class="toasts" aria-label="通知">
    <div v-for="t in S.toasts" :key="t.id" class="toast" :class="t.kind" :role="t.kind === 'error' ? 'alert' : 'status'" aria-atomic="true" @click="dismiss(t.id)">
      <Icon class="toast-icon" :name="t.kind === 'error' ? 'close' : t.kind === 'success' ? 'check' : 'info'" :size="16" aria-hidden="true" />
      <div class="toast-content">
        <div class="toast-text">{{ t.text }}</div>
        <a v-if="t.action?.href" class="toast-action" :href="t.action.href" target="_blank" rel="noopener noreferrer" @click.stop="dismiss(t.id)">{{ t.action.label }}</a>
        <button v-else-if="t.action" type="button" class="toast-action" @click.stop="dismiss(t.id); t.action.run()">{{ t.action.label }}</button>
      </div>
      <button type="button" class="toast-close" title="关闭通知" aria-label="关闭通知" @click.stop="dismiss(t.id)"><Icon name="close" :size="14" /></button>
    </div>
  </TransitionGroup>
</template>

<style scoped>
/* 顶栏下方的右上角通知区；外容器预留充足透明边距防止投影被 overflow 裁切 */
.toasts {
  position: fixed;
  top: calc(44px + env(safe-area-inset-top, 0px));
  right: calc(0px + env(safe-area-inset-right, 0px));
  width: min(412px, calc(100vw - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px)));
  max-height: calc(100dvh - 56px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px));
  display: flex;
  flex-direction: column;
  gap: var(--sp2);
  padding: 12px 16px 24px 20px;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  z-index: 60;
  pointer-events: none;
}
.toast {
  --notice-color: var(--icon);
  display: flex;
  align-items: flex-start;
  gap: 10px;
  flex: none;
  background: var(--elev);
  color: var(--text);
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  padding: 12px 14px;
  box-shadow: 0 6px 20px rgba(28, 24, 18, 0.08), 0 1px 4px rgba(28, 24, 18, 0.04);
  cursor: pointer;
  font-family: var(--font);
  font-size: var(--fs-sm);
  line-height: 1.55;
  pointer-events: auto;
}
:global([data-theme='dark']) .toast {
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45), 0 1px 4px rgba(0, 0, 0, 0.35);
}
.toast-icon { color: var(--notice-color); margin-top: 2px; }
.toast-content { flex: 1; min-width: 0; }
.toast-text { white-space: pre-wrap; overflow-wrap: anywhere; }
.toast-action { display: inline-block; margin-top: 6px; padding: 0; border: 0; background: transparent; color: var(--text); font-weight: 500; font: inherit; cursor: pointer; text-decoration: underline; text-underline-offset: 2px; }
.toast-close { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 24px; height: 24px; margin: -2px -2px 0 0; padding: 0; border: 0; border-radius: var(--r-sm); background: transparent; color: var(--icon); cursor: pointer; }
.toast-close:hover { background: var(--hover); color: var(--text); }
.toast-close:focus-visible, .toast-action:focus-visible { outline: 2px solid var(--line-strong); outline-offset: 2px; }
.toast.error { --notice-color: var(--err); }
.toast.warning { --notice-color: var(--warn); }
.toast.success { --notice-color: var(--ok); }
.notice-enter-active, .notice-leave-active { transition: opacity 0.18s ease, transform 0.18s ease; }
.notice-enter-from, .notice-leave-to { opacity: 0; transform: translateX(12px); }
@media (prefers-reduced-motion: reduce) {
  .notice-enter-active, .notice-leave-active { transition: none; }
  .notice-enter-from, .notice-leave-to { transform: none; }
}
</style>