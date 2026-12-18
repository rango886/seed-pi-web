<script setup>
import { computed, reactive, ref, watch, nextTick, onUnmounted } from 'vue';
import { S, loadFile, attachFromTree, openDiff } from '../store.js';
import { G, gitMark } from '../git.js';
import { openLightbox } from '../settings.js';
import { rawUrl, psdPreviewUrl } from '../api.js';
import { downloadPath } from '../file-download.js';
import { highlightFile, renderMarkdown, IMAGE_EXT, PSD_EXT, HTML_EXT, fmtSize, mediaKind } from '../util.js';

const props = defineProps({ tab: Object, active: { type: Boolean, default: undefined } });
// 未切到该标签前不加载大附件/PSD/图片/语法高亮：切回带有很多已开标签的会话时，正文不会被后台标签拖卡
const isActive = computed(() => (props.active !== undefined ? props.active : !S.activeTab || S.activeTab === props.tab?.id));
const activated = ref(isActive.value);
watch(isActive, (v) => {
  if (v) activated.value = true;
});
const canDiff = computed(() => {
  if (!G.data?.available || G.cwd !== S.cwd) return false;
  const normalize = (p) => S.info.platform === 'win32' ? p.replace(/\\/g, '/').toLowerCase() : p;
  const file = normalize(props.tab.path), root = normalize(G.data.root).replace(/\/$/, '');
  return file.startsWith(root + '/') && !gitMark(props.tab.path)?.ignored && !file.slice(root.length + 1).split('/').includes('.git');
});
const isImage = computed(() => IMAGE_EXT.test(props.tab.path));
const isPsd = computed(() => PSD_EXT.test(props.tab.path));
const isHtml = computed(() => HTML_EXT.test(props.tab.path));
// 音视频直接用浏览器自己的播放器（地址走 /api/fs/raw，支持拖进度条）
const media = computed(() => mediaKind(props.tab.path));
const isMd = computed(() => /\.(md|markdown)$/i.test(props.tab.path));
const canPreview = computed(() => isMd.value || isHtml.value);
const preview = ref(true);
const d = computed(() => props.tab.data);
// markdown 预览里的相对图片（`![](img/a.png)`）按这个文件所在的目录找
const baseDir = computed(() => String(props.tab.path || '').replace(/[\\/][^\\/]*$/, ''));
// 只有真要显示源码且标签已被打开查看时才高亮（markdown/html 预览、图片、PSD 都用不上，大文件高亮一次要好几十毫秒）
const showCode = computed(
  () => activated.value && !!d.value && !d.value.binary && !isImage.value && !isPsd.value && !media.value && !(canPreview.value && preview.value),
);
const html = computed(() => (showCode.value ? highlightFile(props.tab.name, d.value.text) : ''));
const lineCount = computed(() => (d.value?.text ? d.value.text.split('\n').length : 0));
const gutter = computed(() => (showCode.value ? Array.from({ length: lineCount.value }, (_, i) => i + 1).join('\n') : ''));

// ---------- PSD 预览：由后端只解析合成图并渲染成压缩 PNG 缓存，前端直接按 <img> 展示 ----------
const psd = reactive({ loading: false, error: '', url: '', width: 0, height: 0 });
let psdErrorController = null;

function clearPsd() {
  psdErrorController?.abort();
  psdErrorController = null;
  psd.loading = false;
  psd.error = '';
  psd.url = '';
  psd.width = 0;
  psd.height = 0;
}

watch(
  () => [activated.value && isPsd.value, props.tab.path, d.value?.mtime, d.value?.size, d.value?.width, d.value?.height, !!d.value, !!props.tab.error],
  ([active, path, mtime, size, width, height, hasData, hasError]) => {
    psdErrorController?.abort();
    psdErrorController = null;
    if (!active || !path || !hasData || hasError) {
      clearPsd();
      return;
    }
    const nextUrl = psdPreviewUrl(path, { mtime: mtime || 0, size: size || 0 });
    psd.width = width || 0;
    psd.height = height || 0;
    if (nextUrl === psd.url && !psd.error) return;
    psd.url = nextUrl;
    psd.error = '';
    psd.loading = true;
  },
  { immediate: true },
);

function onPsdLoad(e) {
  psd.loading = false;
  psd.error = '';
  const img = e?.target;
  if (!psd.width && img?.naturalWidth) psd.width = img.naturalWidth;
  if (!psd.height && img?.naturalHeight) psd.height = img.naturalHeight;
}

async function onPsdError() {
  psd.loading = false;
  const url = psd.url;
  if (!url) return;
  psd.error = '无法生成预览图片';
  // 再拉一次错误说明给用户（后端返回 JSON error），不阻塞主流程
  psdErrorController?.abort();
  const controller = new AbortController();
  psdErrorController = controller;
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (controller.signal.aborted || psd.url !== url) return;
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      if (data?.error) psd.error = data.error;
    }
  } catch {}
}

// ---------- HTML 预览：2MB 以内直接用已读内容；超大 HTML 再补拉完整正文 ----------
const htmlFull = reactive({ loading: false, error: '', text: '' });
let htmlController = null;
let htmlSeq = 0;

function clearHtmlFull() {
  htmlController?.abort();
  htmlController = null;
  htmlFull.loading = false;
  htmlFull.error = '';
  htmlFull.text = '';
}

watch(
  () => [activated.value && isHtml.value && preview.value, props.tab.path, d.value, !!props.tab.error],
  async ([active, path, data, hasError]) => {
    clearHtmlFull();
    if (!active || !path || !data || data.binary || hasError || !data.truncated) return;
    const seq = ++htmlSeq;
    const controller = new AbortController();
    htmlController = controller;
    htmlFull.loading = true;
    try {
      const res = await fetch(`${rawUrl(path)}&t=${data.mtime || 0}`, { signal: controller.signal });
      if (!res.ok) throw new Error(`读取失败（${res.status}）`);
      const text = await res.text();
      if (seq !== htmlSeq || controller.signal.aborted) return;
      htmlFull.text = text;
    } catch (e) {
      if (seq !== htmlSeq || controller.signal.aborted) return;
      htmlFull.error = e?.message || String(e);
    } finally {
      if (seq === htmlSeq) htmlFull.loading = false;
    }
  },
  { immediate: true },
);

const htmlDoc = computed(() => (d.value?.truncated ? htmlFull.text : d.value?.text || ''));
const showHtmlPreview = computed(() => activated.value && isHtml.value && preview.value && !!d.value && !d.value.binary && !props.tab.error);

onUnmounted(() => {
  htmlSeq++;
  clearPsd();
  clearHtmlFull();
});
// 点图片全屏看。预览里有多张就只在这份文件里的图之间翻（灯箱本身不挑来源）
function zoomImage(e) {
  const img = e.target.closest?.('img');
  if (!img) return;
  e.preventDefault();
  const all = [...e.currentTarget.querySelectorAll('img')].filter((el) => el.complete && el.naturalWidth > 0);
  const i = all.indexOf(img);
  if (i < 0) return;
  openLightbox(
    all.map((el) => ({ src: el.currentSrc || el.src, alt: el.alt || '' })),
    i,
  );
}
const size = computed(() => fmtSize(d.value?.size ?? 0));

// 从回复里点 a.js:12 打开：滚到那一行并高亮一下
const contentEl = ref(null);
const srcEl = ref(null);
const hlTop = ref(-1);
watch(
  () => [props.tab.jump, showCode.value, html.value],
  async () => {
    const line = props.tab.line;
    if (!line || !showCode.value) return (hlTop.value = -1);
    await nextTick();
    const pre = srcEl.value;
    const box = contentEl.value;
    if (!pre || !box) return;
    const cs = getComputedStyle(pre);
    const lh = parseFloat(cs.lineHeight) || 20;
    const top = parseFloat(cs.paddingTop) + (Math.min(line, lineCount.value) - 1) * lh;
    hlTop.value = top;
    box.scrollTop = Math.max(0, top - box.clientHeight / 3);
  },
  { immediate: true },
);
</script>

<template>
  <div class="viewer">
    <div class="bar row">
      <span class="ellipsis grow" :title="tab.path">{{ tab.path }}</span>
      <span v-if="d" class="dim">{{ size }}<template v-if="isPsd && psd.width && psd.height"> · {{ psd.width }} × {{ psd.height }}</template><template v-else-if="lineCount"> · {{ lineCount }} 行</template></span>
      <label v-if="canPreview" class="row chk"><input v-model="preview" type="checkbox" />预览</label>
      <button v-if="canDiff" class="btn sm" title="对比上次提交与当前磁盘内容" @click="openDiff(tab.path, { mode: 'head', cwd: G.data.root })">对比</button>
      <button class="btn sm" title="把这个文件加到输入框的附件里" @click="attachFromTree(tab.path)">@ 引用</button>
      <button class="btn sm" title="下载这个文件" :disabled="!tab.path || !!tab.error" @click="downloadPath(tab.path)">下载</button>
      <button class="btn sm" @click="loadFile(tab)">刷新</button>
    </div>
    <div ref="contentEl" class="content" :class="{ 'html-preview': showHtmlPreview }">
      <div v-if="!activated || (tab.loading && !d)" class="dim pad">加载中…</div>
      <div v-else-if="tab.error" class="err pad">{{ tab.error }}</div>
      <div v-else-if="isImage" class="img" @click="zoomImage"><img :src="rawUrl(tab.path) + '&t=' + (d?.mtime || 0)" decoding="async" alt="" /></div>
      <div v-else-if="isPsd" class="img psd-box" @click="zoomImage">
        <div v-if="psd.loading" class="dim pad psd-status"><span class="spin" />正在渲染 PSD 预览…</div>
        <div v-if="psd.error" class="err pad">PSD 预览失败：{{ psd.error }}</div>
        <img v-if="psd.url && !psd.error" :src="psd.url" :alt="tab.name" :class="{ loading: psd.loading }" decoding="async" @load="onPsdLoad" @error="onPsdError" />
      </div>
      <div v-else-if="media" :key="tab.path + (d?.mtime || 0)" class="img media-box">
        <!-- 套一层 .md-media，由 media.js 接管成自绘播放器（整个块按文件 + 修改时间重建，不跟 Vue 的补丁打架） -->
        <span class="md-media">
          <video v-if="media === 'video'" :src="rawUrl(tab.path) + '&t=' + (d?.mtime || 0)" :data-name="tab.name" preload="metadata" playsinline />
          <audio v-else :src="rawUrl(tab.path) + '&t=' + (d?.mtime || 0)" :data-name="tab.name" preload="metadata" />
        </span>
      </div>
      <div v-else-if="d?.binary" class="dim pad">二进制文件，不显示内容</div>
      <div v-else-if="showHtmlPreview" class="html-frame-wrap">
        <div v-if="htmlFull.loading" class="dim pad">加载中…</div>
        <div v-else-if="htmlFull.error" class="err pad">HTML 预览失败：{{ htmlFull.error }}</div>
        <iframe
          v-else
          :key="tab.path + ':' + (tab.request || 0) + ':' + (d?.mtime || 0)"
          class="html-frame"
          :srcdoc="htmlDoc"
          sandbox="allow-scripts allow-forms allow-popups allow-modals"
          referrerpolicy="no-referrer"
          :title="tab.name"
        />
      </div>
      <div v-else-if="isMd && preview" class="md pad mdview" v-html="renderMarkdown(d?.text, baseDir)" @click="zoomImage" />
      <div v-else-if="d" class="code">
        <pre class="gutter">{{ gutter }}</pre>
        <div class="src-wrap">
          <div v-if="hlTop >= 0" :key="tab.jump" class="line-hl" :style="{ top: hlTop + 'px' }" />
          <pre ref="srcEl" class="src hljs" v-html="html" />
        </div>
      </div>
      <div v-if="d?.truncated && !isImage && !isPsd && !media && !showHtmlPreview" class="warn pad">文件太大，只显示了前 2MB</div>
    </div>
  </div>
</template>

<style scoped>
.viewer { flex: 1; display: flex; flex-direction: column; min-height: 0; background: var(--panel); }
.bar { flex-wrap: wrap; padding: 8px 14px; border-bottom: 1px solid var(--line-2); font-size: var(--fs-sm); min-height: 44px; color: var(--text-2); }
.chk { gap: 6px; cursor: pointer; }
.chk input { margin: 0; accent-color: var(--primary-bg); }
.content { flex: 1; overflow: auto; background: var(--panel); }
.content.html-preview { overflow: hidden; display: flex; flex-direction: column; min-height: 0; }
.html-frame-wrap { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.html-frame { flex: 1; width: 100%; height: 100%; border: 0; background: #fff; display: block; }
.pad { padding: 16px 24px; }
.mdview { max-width: 900px; margin: 0 auto; line-height: var(--lh); }
/* 图片：直接放在面板底色上居中，不铺棋盘格 */
.img { padding: 16px; min-height: 100%; display: flex; align-items: center; justify-content: center; }
.img img { display: block; max-width: 100%; max-height: calc(100vh - 160px); object-fit: contain; border-radius: var(--r-md); cursor: zoom-in; transition: opacity 0.18s ease; }
.psd-box { position: relative; }
.psd-status { position: absolute; display: inline-flex; align-items: center; gap: 8px; }
.psd-box img.loading { opacity: 0; }
/* 标签页里地方大，视频可以比对话里高不少；音频卡片宽一点 */
.media-box :deep(.mp-video video) { max-height: calc(100vh - 200px); }
.media-box :deep(.mp-audio) { width: min(100%, 560px); }
.code { display: flex; min-width: max-content; font-family: var(--font-code); font-size: var(--fs-code); line-height: 1.6; }
.gutter { margin: 0; padding: 10px 12px 10px 14px; text-align: right; color: var(--text-3); background: var(--panel-2); border-right: 1px solid var(--line); user-select: none; position: sticky; left: 0; z-index: 1; font: inherit; }
.src-wrap { position: relative; flex: 1; }
.src { position: relative; margin: 0; padding: 10px 16px; white-space: pre; font: inherit; }
/* 跳转到的那一行：淡淡的强调色底，过两秒淡掉一些 */
.line-hl { position: absolute; left: 0; right: 0; height: 1.6em; background: var(--accent-soft); animation: hl 2.4s ease-out forwards; pointer-events: none; }
@keyframes hl { 0%, 40% { opacity: 1; } 100% { opacity: 0.45; } }
</style>
