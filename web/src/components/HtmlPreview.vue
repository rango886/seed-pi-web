<script setup>
import { computed, onMounted, onBeforeUnmount, ref } from 'vue';
import { http } from '../api.js';
import { saveBlob } from '../download.js';
import { highlightFile } from '../util.js';
import { openPreviewTab, previewDocument, PREVIEW_SANDBOX } from '../html-document.js';
import Icon from './Icon.vue';

const props = defineProps({ source: String, src: String, base: String, manual: Boolean, standalone: Boolean });
const panel = ref(null), frame = ref(null);
const text = ref(props.source || '');
const code = ref(props.manual);
const ready = ref(false), busy = ref(false), saving = ref(false), menu = ref(false);
const error = ref(''), notice = ref('');
const doc = ref(''), height = ref(220), revision = ref(0);
const title = computed(() => props.src?.split(/[\\/]/).pop() || 'HTML');
const highlighted = computed(() => code.value ? highlightFile('index.html', text.value) : '');
let grant, observer, disposed = false, timer;

async function run() {
  if (busy.value) return;
  observer?.disconnect();
  busy.value = true;
  error.value = '';
  code.value = false;
  menu.value = false;
  try {
    if (props.src && !props.base) throw new Error('会话没有可用的工作目录');
    const { base: directory, src, standalone } = props;
    const inline = !standalone && !src && /<script\b[^>]*\bsrc\s*=/i.test(text.value) ? text.value : undefined;
    grant = directory ? await http.post('/api/preview', { base: directory, src, standalone, inline }) : null;
    if (disposed) return;
    if (props.src) text.value = grant.source;
    const base = grant ? `${location.origin}/api/preview-assets/${grant.id}/` : '';
    const inlineDemo = !standalone && !src && !props.manual;
    doc.value = previewDocument(text.value, base, document.documentElement.dataset.theme === 'dark', inlineDemo);
    revision.value++;
    ready.value = true;
  } catch (e) { error.value = e.message; }
  finally { busy.value = false; }
}
function resize(e) {
  if (e.source !== frame.value?.contentWindow || e.origin !== 'null' || e.data?.type !== 'seed-preview-size') return;
  const n = e.data.height;
  if (Number.isFinite(n) && n > 0) height.value = Math.max(72, Math.min(n, 760));
}
onMounted(() => {
  if (!props.standalone) window.addEventListener('message', resize);
  if (props.manual) return;
  if (props.standalone || !window.IntersectionObserver) return void run();
  observer = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) run();
  }, { rootMargin: '300px' });
  observer.observe(panel.value);
});
onBeforeUnmount(() => {
  disposed = true;
  clearTimeout(timer);
  observer?.disconnect();
  window.removeEventListener('message', resize);
});
function notify(msg) {
  clearTimeout(timer);
  notice.value = msg;
  timer = setTimeout(() => { notice.value = ''; }, 4000);
}
async function copy() {
  try { await navigator.clipboard.writeText(text.value); notify('已复制源码'); }
  catch { notify('复制失败，请手动选择源码'); }
}
async function fullscreen() {
  try {
    if (document.fullscreenElement === panel.value) await document.exitFullscreen();
    else await panel.value.requestFullscreen();
  } catch { notify('浏览器不支持全屏'); }
}
function newTab() {
  try { openPreviewTab(doc.value, title.value); } catch (e) { notify(e.message); }
}
async function download(format) {
  menu.value = false;
  saving.value = true;
  try {
    const blob = format === 'raw' ? new Blob([text.value], { type: 'text/html;charset=utf-8' }) :
      await http.postBlob('/api/preview/export', { id: grant.id, source: text.value, format });
    saveBlob(blob, format === 'zip' ? 'preview.zip' : props.src ? title.value : 'index.html');
  } catch (e) { notify(e.message); }
  finally { saving.value = false; }
}
</script>

<template>
  <section ref="panel" class="hp" :class="{ standalone }" @keydown.esc="menu = false">
    <div v-if="!standalone" class="tools" @focusout="!$event.currentTarget.contains($event.relatedTarget) && (menu = false)">
      <button type="button" :aria-pressed="!code" @click="ready ? code = false : run()">预览</button>
      <button type="button" :disabled="!!src && !ready" :aria-pressed="code" @click="code = true">源码</button>
      <span class="ellipsis grow" :title="src">{{ src ? title : '' }}</span>
      <button v-if="ready || error" type="button" title="重新运行" :disabled="busy" @click="run"><Icon name="refresh" :size="14" /></button>
      <button type="button" title="复制源码" :disabled="!!src && !ready" @click="copy"><Icon name="copy" :size="14" /></button>
      <button type="button" title="下载" :disabled="saving || (!!src && !ready)" :aria-expanded="menu" @click="menu = !menu"><Icon name="download" :size="14" /></button>
      <button v-if="ready" type="button" title="在新标签页预览" @click="newTab"><Icon name="external-link" :size="14" /></button>
      <button type="button" title="切换全屏" @click="fullscreen"><Icon name="fullscreen" :size="14" /></button>
      <div v-if="menu" class="exports" @click="menu = false">
        <button type="button" @click="download('raw')">原始 HTML</button>
        <button v-if="grant" type="button" @click="download('single')">独立 HTML（内嵌静态资源）</button>
        <button v-if="grant" type="button" @click="download('zip')">ZIP（含静态资源）</button>
        <small v-if="grant">不收集 JS 动态加载的资源</small>
      </div>
    </div>
    <div v-if="notice" class="hint" role="status">{{ notice }}</div>
    <pre v-if="code" class="source"><code class="hljs" v-html="highlighted" /></pre>
    <div v-else-if="error" class="hint err">预览失败：{{ error }}</div>
    <div v-else-if="busy || !ready" class="hint">正在加载预览…</div>
    <iframe v-if="ready" v-show="!code && !error && !busy" :key="revision" ref="frame" :title="title"
      :sandbox="PREVIEW_SANDBOX" referrerpolicy="no-referrer" :srcdoc="doc" :style="{ height: height + 'px' }" />
  </section>
</template>

<style scoped>
.hp { margin: var(--para, 12px) 0; border: 1px solid var(--line); border-radius: var(--r-md); background: var(--panel); }
.tools { position: relative; flex: none; display: flex; align-items: center; gap: 2px; padding: 3px 6px 4px; border-bottom: 1px solid var(--line-2); font: 400 var(--fs-xs)/1.25 var(--font); color: var(--text-2); }
.tools span { margin-inline: 6px; color: var(--text-3); }
.tools button {
  appearance: none; border: 0; background: transparent; border-radius: var(--r-xs); color: inherit; font: inherit;
  display: inline-flex; align-items: center; justify-content: center; min-height: 24px; padding: 0 8px;
  white-space: nowrap; cursor: pointer; transition: background .12s, color .12s;
}
.tools button[title] { width: 24px; padding: 0; color: var(--text-3); }
.tools button:enabled:hover, .tools button[aria-expanded=true] { color: var(--icon-hover); background: var(--hover); }
.tools button[aria-pressed=true] { background: var(--active); color: var(--text); font-weight: 500; }
.tools button:focus-visible { outline: 2px solid var(--line-strong); outline-offset: -1px; }
.tools button:disabled { opacity: .4; cursor: default; }
.hp iframe, .hp .source { border-radius: 0 0 var(--r-inner) var(--r-inner); }
.hp iframe { border: none; width: 100%; display: block; max-height: 75vh; }
.hp .source { margin: 0; padding: 14px 16px; overflow: auto; max-height: 65vh; background: var(--code-bg); font: var(--fs-code)/1.5 var(--font-code); }
.hp .source code { white-space: pre; padding: 0; background: none; font: inherit; }
.hint { padding: 10px 14px; font-size: var(--fs-sm); overflow-wrap: anywhere; }
.exports { position: absolute; z-index: 5; top: 100%; right: 6px; display: grid; background: var(--elev); padding: 5px; border-radius: var(--r-md); border: 1px solid var(--line); box-shadow: var(--shadow-lg); }
.exports button { justify-content: flex-start; min-height: 30px; color: var(--text); }
.exports small { color: var(--text-2); padding: 5px 8px; }
@media (pointer: coarse) { .tools button { min-height: 32px; } .tools button[title] { width: 30px; } }
.standalone, .hp:fullscreen { display: flex; flex: 1; flex-direction: column; min-height: 0; margin: 0; border: none; border-radius: 0; }
.standalone iframe, .hp:fullscreen iframe, .hp:fullscreen .source { flex: 1; min-height: 0; max-height: none; border-radius: 0; }
</style>
