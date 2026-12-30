<script setup>
import { computed, ref, watch, nextTick } from 'vue';
import { UI, DEFAULTS, FONT_PRESETS, MONO_PRESETS, FAVICON_BG_PRESETS, normalizeHexColor, buildFaviconDataUrl, view, resetSettings } from '../settings.js';
import { toast, readBackup, restoreBackup } from '../store.js';
import { DISPLAY_MODES } from '../block-display.js';
import { flushPrefs, freezePrefs, getUiStorageMode, setUiStorageMode } from '../prefs.js';
import Icon from './Icon.vue';

const close = () => (view.settingsOpen = false);
const fileInput = ref(null);
const modalEl = ref(null);
const uiStorageMode = ref(getUiStorageMode());
function changeUiStorage(mode) {
  if (mode === uiStorageMode.value) return;
  uiStorageMode.value = setUiStorageMode(mode);
  toast(mode === 'browser' ? '已切到仅本浏览器（已复制当前界面状态），刷新页面后生效' : '已切到同步到文件，刷新页面后生效');
}
const sideButtons = [
  ['newShow', 'newLabel', '当前目录', '隐藏后 Alt+N 照样能用'],
  ['tempShow', 'tempLabel', '临时对话', '隐藏后 Alt+T 照样能用'],
  ['dirShow', 'dirLabel', '选择目录', '隐藏后 Alt+Shift+N 照样能用'],
];

watch(
  () => view.settingsOpen,
  (open) => {
    if (open) nextTick(() => modalEl.value?.focus());
  },
);

async function exportSettings() {
  let backup;
  try {
    await flushPrefs();
    backup = await readBackup();
  } catch (err) {
    toast(`导出失败：${err.message}`, 'error');
    return;
  }
  const name = `seed-pi-web-settings-${new Date().toISOString().slice(0, 10)}.json`;
  const data = { app: 'seed-pi-web', kind: 'settings', version: 4, exportedAt: new Date().toISOString(), ...backup };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast(`已导出 ${name}`);
}

async function importSettings(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    toast('导入失败：这个文件不是 JSON', 'error');
    return;
  }
  if (data?.app !== 'seed-pi-web' || data.version !== 4) {
    toast('导入失败：不是当前版本 seed-pi-web 导出的设置文件', 'error');
    return;
  }
  const backup = {};
  for (const k of ['prefs', 'favorites', 'archived', 'starred']) if (data[k] !== undefined) backup[k] = data[k];
  freezePrefs();
  try {
    await restoreBackup(backup);
  } catch (err) {
    toast(`导入失败：${err.message}，正在重新载入…`, 'error');
    setTimeout(() => location.reload(), 1500);
    return;
  }
  toast('已导入，正在重新载入…', 'info', 3000);
  setTimeout(() => location.reload(), 700);
}

const fontFields = [
  { key: 'font', label: '界面字体', presets: FONT_PRESETS },
  { key: 'chatFont', label: '聊天字体', presets: FONT_PRESETS },
  { key: 'codeFont', label: '代码／终端等宽字体', presets: MONO_PRESETS },
];
const faviconBg = computed(() => normalizeHexColor(UI.faviconBg));
const faviconPreview = computed(() => buildFaviconDataUrl(faviconBg.value));
const isFaviconPreset = computed(() => FAVICON_BG_PRESETS.some((p) => p.value === faviconBg.value));
const faviconHexInput = ref(faviconBg.value);
watch(faviconBg, (v) => { faviconHexInput.value = v; });
function onFaviconColorInput(e) {
  UI.faviconBg = normalizeHexColor(e.target.value);
}
function commitFaviconHex() {
  const raw = faviconHexInput.value.trim();
  const withHash = raw.startsWith('#') ? raw : `#${raw}`;
  const normalized = normalizeHexColor(withHash, '');
  if (normalized) {
    UI.faviconBg = normalized;
    faviconHexInput.value = normalized;
  } else {
    faviconHexInput.value = faviconBg.value;
  }
}
const isPreset = (v, field) => (field.key === 'chatFont' && v === '') || field.presets.some((f) => f.value === v);
const fontCustom = ref(Object.fromEntries(fontFields.map((field) => [field.key, !isPreset(UI[field.key], field)])));
function onFontPick(e, field) {
  const v = e.target.value;
  if (v === '__custom') {
    fontCustom.value[field.key] = true;
    return;
  }
  fontCustom.value[field.key] = false;
  UI[field.key] = v;
}
for (const field of fontFields) {
  watch(() => UI[field.key], (v) => { fontCustom.value[field.key] = !isPreset(v, field); });
}
function onKey(e) {
  if (e.key === 'Escape') {
    e.stopPropagation();
    close();
  }
}

const textSliders = [
  ['fontSize', '界面字号', 12, 20, 1, (v) => `${v}px`],
  ['userFontSize', '用户消息字号', 12, 24, 1, (v) => `${v}px`],
  ['chatFontSize', '助手回复字号', 12, 24, 1, (v) => `${v}px`],
  ['codeFontSize', '代码字号', 11, 18, 1, (v) => `${v}px`],
  ['toolFontSize', '工具调用字号', 10, 24, 1, (v) => `${v}px`],
  ['thinkingFontSize', '思考字号', 10, 24, 1, (v) => `${v}px`],
  ['lineHeight', '行高', 1.3, 2.1, 0.05, (v) => v.toFixed(2)],
  ['letterSpacing', '字间距', 0, 1.5, 0.1, (v) => `${v.toFixed(1)}px`],
  ['paraGap', '段落间距', 0.2, 2, 0.1, (v) => `${v.toFixed(1)}em`],
];
const layoutSliders = [
  ['spacing', '整体间距', 0.7, 1.5, 0.05, (v) => `${Math.round(v * 100)}%`],
  ['radius', '全局圆角', 0, 20, 1, (v) => `${v}px`],
  ['chatWidth', '聊天区宽度', 0, 1400, 20, (v) => (v ? `${v}px` : '铺满')],
];
</script>

<template>
  <Teleport to="body">
    <Transition name="set-modal">
      <div v-if="view.settingsOpen" class="settings-mask" @mousedown.self="close" @keydown="onKey">
        <div ref="modalEl" class="settings-modal" role="dialog" aria-modal="true" aria-label="界面设置" tabindex="-1">
        <header class="head">
          <div class="title">界面设置</div>
          <div class="grow" />
          <button class="btn icon sm flat" title="关闭 (Esc)" aria-label="关闭界面设置" @click="close">
            <Icon name="close" :size="16" />
          </button>
          <input ref="fileInput" type="file" accept=".json,application/json" style="display: none" @change="importSettings" />
        </header>

        <div class="body">
          <!-- 外观：仅明暗双色（极简 Codex 风格，无主题色 / 多风格） -->
          <section>
            <h3>外观</h3>
            <div class="card">
              <div class="item">
                <span class="label">深浅色</span>
                <div class="seg">
                  <button v-for="[v, l] in [['light', '浅色'], ['dark', '深色'], ['auto', '跟随系统']]" :key="v" :class="{ on: UI.theme === v }" @click="UI.theme = v">{{ l }}</button>
                </div>
              </div>
              <div class="item col">
                <div class="fav-head">
                  <span class="label">网页图标背景色</span>
                  <img :src="faviconPreview" alt="网页图标预览" class="fav-preview" />
                </div>
                <div class="fav-row" role="group" aria-label="网页图标背景色">
                  <button
                    v-for="p in FAVICON_BG_PRESETS"
                    :key="p.value"
                    type="button"
                    class="swatch"
                    :class="{ on: faviconBg === p.value }"
                    :style="{ background: p.value }"
                    :title="p.label"
                    :aria-label="p.label"
                    :aria-pressed="faviconBg === p.value"
                    @click="UI.faviconBg = p.value"
                  />
                  <label class="swatch custom" :class="{ on: !isFaviconPreset }" :style="!isFaviconPreset ? { background: faviconBg } : null" title="自定义颜色">
                    <input type="color" :value="faviconBg" aria-label="自定义网页图标背景色" @input="onFaviconColorInput" />
                    <span class="custom-mark">+</span>
                  </label>
                  <input
                    v-model="faviconHexInput"
                    type="text"
                    class="input mono fav-hex"
                    maxlength="7"
                    spellcheck="false"
                    aria-label="网页图标背景色色值"
                    placeholder="#ffffff"
                    @change="commitFaviconHex"
                    @blur="commitFaviconHex"
                    @keydown.enter.prevent="commitFaviconHex"
                  />
                </div>
              </div>
            </div>
          </section>

          <!-- 布局 -->
          <section>
            <h3>布局</h3>
            <div class="card">
              <div v-for="[k, l, min, max, step, fmt] in layoutSliders" :key="k" class="item">
                <span class="label">{{ l }}</span>
                <input v-model.number="UI[k]" type="range" :aria-label="l" :min="min" :max="max" :step="step" class="range" @dblclick="UI[k] = DEFAULTS[k]" />
                <span class="val">{{ fmt(UI[k]) }}</span>
              </div>
            </div>
          </section>

          <!-- 文字 -->
          <section>
            <h3>文字</h3>
            <div class="card">
              <div v-for="field in fontFields" :key="field.key" class="item col">
                <span class="label">{{ field.label }}</span>
                <select class="input" :aria-label="field.label" :value="fontCustom[field.key] ? '__custom' : UI[field.key]" @change="onFontPick($event, field)">
                  <option v-if="field.key === 'chatFont'" value="">跟随界面字体</option>
                  <option v-for="f in field.presets" :key="f.value" :value="f.value">{{ f.label }}</option>
                  <option value="__custom">自定义…</option>
                </select>
                <input v-if="fontCustom[field.key]" v-model.lazy="UI[field.key]" class="input" :aria-label="field.label + '（自定义）'" placeholder="CSS 字体名，例如 'LXGW WenKai' 或 'JetBrains Mono'" />
              </div>
              <div v-for="[k, l, min, max, step, fmt] in textSliders" :key="k" class="item">
                <span class="label">{{ l }}</span>
                <input v-model.number="UI[k]" type="range" :aria-label="l" :min="min" :max="max" :step="step" class="range" @dblclick="UI[k] = DEFAULTS[k]" />
                <span class="val">{{ fmt(UI[k]) }}</span>
              </div>
              <details class="text-preview">
                <summary>文字预览</summary>
                <div class="preview user-message-sample" aria-label="用户消息字号预览">
                  <div class="sample-bubble">用户消息预览：你好 Hello，帮我看一下这段代码。</div>
                </div>
                <div class="preview md" aria-label="助手回复字号预览">
                  <p>助手回复预览 Preview：敏捷的棕色狐狸跳过了懒狗。The quick brown fox jumps over the lazy dog. <code>const x = 42</code></p>
                  <p>第二段，用来看段落间距和行高是否舒服。0O 1lI {} [] =&gt; ===</p>
                  <blockquote><p>引用块长这样</p></blockquote>
                </div>
                <div class="preview process-samples" aria-label="工具调用和思考字号预览">
                  <div class="blk tool-execution"><div class="blk-body">工具调用预览 Tool output：读取文件，共 42 行。</div></div>
                  <div class="blk prose thinking-block"><div class="blk-body prose">思考预览 Thinking：先分析问题，再逐步验证。</div></div>
                </div>
              </details>
            </div>
          </section>

          <!-- 行为 -->
          <section>
            <h3>使用习惯</h3>
            <div class="card">
              <div class="item">
                <span class="label">发送消息</span>
                <div class="seg">
                  <button :class="{ on: UI.sendKey === 'enter' }" @click="UI.sendKey = 'enter'">Enter</button>
                  <button :class="{ on: UI.sendKey === 'ctrlEnter' }" @click="UI.sendKey = 'ctrlEnter'">Ctrl + Enter</button>
                </div>
              </div>
              <div v-for="[key, label] in [['thinkingDisplay', '思考过程'], ['toolsDisplay', '工具调用']]" :key="key" class="item">
                <span class="label">{{ label }}</span>
                <div class="seg" :aria-label="label">
                  <button v-for="mode in DISPLAY_MODES" :key="mode.value" :class="{ on: UI[key] === mode.value }" :aria-pressed="UI[key] === mode.value" @click="UI[key] = mode.value">{{ mode.label }}</button>
                </div>
              </div>
              <label class="item">
                <span class="label">顶栏显示用量</span>
                <input v-model="UI.topStatus" type="checkbox" class="switch" />
              </label>
            </div>
          </section>

          <!-- 附件 -->
          <section>
            <h3>附件</h3>
            <div class="card">
              <label class="item">
                <span class="label">发送后保留附件</span>
                <input v-model="UI.keepAttachments" type="checkbox" class="switch" />
              </label>
              <div class="item col">
                <span class="label">上传目录</span>
                <input v-model.lazy.trim="UI.uploadDir" aria-label="上传目录" class="input mono" :placeholder="DEFAULTS.uploadDir" @change="!UI.uploadDir && (UI.uploadDir = DEFAULTS.uploadDir)" />
              </div>
              <div class="item">
                <span class="label">单个文件上传上限</span>
                <input v-model.number="UI.uploadMaxMB" aria-label="单个文件上传上限" type="number" min="1" class="input num" />
                <span class="val">MB</span>
              </div>
            </div>
          </section>

          <!-- 存储 -->
          <section>
            <h3>存储</h3>
            <div class="card">
              <div class="item" title="设置项、输入历史、最近模型、附件草稿与未读状态始终同步到后端文件；侧栏展开/宽度、视图筛选、当前目录/会话等界面状态按此开关存储（切换后刷新页面生效）">
                <span class="label">界面状态存储位置</span>
                <div class="seg" role="group" aria-label="界面状态存储位置">
                  <button :class="{ on: uiStorageMode === 'server' }" :aria-pressed="uiStorageMode === 'server'" @click="changeUiStorage('server')">同步到文件</button>
                  <button :class="{ on: uiStorageMode === 'browser' }" :aria-pressed="uiStorageMode === 'browser'" @click="changeUiStorage('browser')">仅本浏览器</button>
                </div>
              </div>
            </div>
          </section>

          <!-- 侧栏按钮 -->
          <section>
            <h3>侧栏按钮</h3>
            <div class="card">
              <div v-for="[showKey, labelKey, defaultLabel, hint] in sideButtons" :key="showKey" class="side-btn-row" :title="hint">
                <label class="item">
                  <span class="label">显示「{{ defaultLabel }}」按钮</span>
                  <input v-model="UI[showKey]" type="checkbox" class="switch" />
                </label>
                <input
                  v-if="UI[showKey]"
                  v-model.trim="UI[labelKey]"
                  type="text"
                  class="input side-btn-input"
                  :aria-label="`${defaultLabel}按钮文字`"
                  :placeholder="`默认：${defaultLabel}`"
                />
              </div>
            </div>
          </section>

          <!-- 临时会话 -->
          <section v-if="UI.tempShow">
            <h3>临时会话</h3>
            <div class="card">
              <div class="item col">
                <span class="label">临时文件夹建在哪</span>
                <input v-model.lazy.trim="UI.tempRoot" aria-label="临时文件夹建在哪" class="input mono" :placeholder="DEFAULTS.tempRoot" title="{data} = ~/.seed-pi-web，还能用 {home} {tmp}，~ 开头按用户目录。放 {tmp} 的话系统清理时可能被删" @change="!UI.tempRoot && (UI.tempRoot = DEFAULTS.tempRoot)" />
              </div>
              <div class="item col">
                <span class="label">文件夹名</span>
                <input v-model.lazy.trim="UI.tempName" aria-label="临时文件夹名" class="input mono" :placeholder="DEFAULTS.tempName" title="{date} 日期、{time} 时分秒、{rand} 4 位随机字符，重名自动加 -1、-2。没用上的空文件夹过一天自动清掉" @change="!UI.tempName && (UI.tempName = DEFAULTS.tempName)" />
              </div>
            </div>
          </section>
        </div>

        <footer class="foot">
          <button class="btn sm flat" @click="exportSettings">导出</button>
          <button class="btn sm flat" @click="fileInput.click()">导入</button>
          <div class="grow" />
          <button class="btn sm flat" @click="resetSettings">恢复默认</button>
        </footer>
      </div>
    </div>
  </Transition>
  </Teleport>
</template>

<style scoped>
.settings-mask {
  position: fixed;
  inset: 0;
  z-index: 55;
  background: var(--mask-bg);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4vh 16px;
}
.settings-modal {
  width: clamp(520px, 48vw, 720px);
  max-width: 100%;
  max-height: min(820px, 88vh);
  background: var(--elev);
  border: 1px solid var(--line);
  border-radius: var(--r-xl);
  box-shadow: var(--shadow-lg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  outline: none;
}
.head { display: flex; align-items: center; gap: 8px; min-height: 52px; padding: 12px 20px 12px 24px; border-bottom: 1px solid var(--line-2); }
.title { font-size: calc(var(--fs) + 2px); font-weight: 600; color: var(--text); }
.body { flex: 1; min-height: 0; overflow-y: auto; padding: 0 24px; scrollbar-gutter: stable; }
section { padding: 20px 0; }
section + section { border-top: 1px solid var(--line-2); }
h3 { font-size: var(--fs-xs); font-weight: 600; color: var(--text-3); margin: 0 0 10px; letter-spacing: 0.02em; }
.card { display: flex; flex-direction: column; gap: 4px; }
.item { display: flex; align-items: center; gap: 12px; padding: 8px 0; min-height: 42px; cursor: default; }
label.item { cursor: pointer; }
.item.col { flex-direction: column; align-items: stretch; gap: 8px; }
.label { flex: 1; min-width: 0; color: var(--text-2); font-size: var(--fs-sm); }
.item.col .label { flex: none; }
.item:has(.range) .label { flex: 0 0 104px; }
.val { flex: 0 0 54px; text-align: right; color: var(--text-3); font-variant-numeric: tabular-nums; font-size: var(--fs-xs); }

.range { flex: 1; min-width: 0; width: 0; height: 20px; margin: 0; appearance: none; background: transparent; cursor: pointer; }
.range::-webkit-slider-runnable-track { height: 3px; border-radius: 9999px; background: var(--active); }
.range::-moz-range-track { height: 3px; border-radius: 9999px; background: var(--active); }
.range::-webkit-slider-thumb { appearance: none; width: 14px; height: 14px; margin-top: -5.5px; border: 2px solid var(--primary-bg); border-radius: 50%; background: var(--panel); box-shadow: var(--shadow-sm); }
.range::-moz-range-thumb { width: 10px; height: 10px; border: 2px solid var(--primary-bg); border-radius: 50%; background: var(--panel); box-shadow: var(--shadow-sm); }
.range:focus-visible { outline: 2px solid var(--line-strong); outline-offset: 4px; border-radius: var(--r-sm); }

/* Codex 分段按钮：柔灰底槽 + 浮起白色/亮灰选中块 */
.seg { display: inline-flex; flex: none; background: var(--hover); border-radius: var(--r-md); padding: 3px; gap: 2px; }
.seg button { border: 0; background: transparent; padding: 5px 11px; border-radius: calc(var(--r-md) - 2px); cursor: pointer; color: var(--text-2); font-size: var(--fs-xs); font-weight: 500; white-space: nowrap; transition: background 0.14s ease, color 0.14s ease, box-shadow 0.14s ease; }
.seg button:hover { color: var(--text); }
.seg button.on { background: var(--panel); color: var(--text); box-shadow: var(--shadow-sm); }

/* 网页图标背景色：预设色块 + 自定义取色器 + 色值输入 */
.fav-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.fav-preview { width: 22px; height: 22px; border-radius: 6px; border: 1px solid var(--line); flex: none; display: block; }
.fav-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.swatch {
  position: relative;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: 7px;
  cursor: pointer;
  flex: none;
  transition: transform 0.12s ease, box-shadow 0.12s ease;
}
.swatch:hover { transform: scale(1.08); }
.swatch.on { box-shadow: 0 0 0 2px var(--elev), 0 0 0 4px var(--text); }
.swatch.custom {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: conic-gradient(from 0deg, #e11d48, #d97706, #059669, #0891b2, #2563eb, #7c3aed, #e11d48);
  overflow: hidden;
}
.swatch.custom input[type='color'] {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  cursor: pointer;
  border: 0;
  padding: 0;
}
.swatch.custom .custom-mark {
  pointer-events: none;
  font-size: 13px;
  font-weight: 700;
  line-height: 1;
  color: #fff;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.55);
}
.fav-hex { width: 88px; height: 28px; padding: 0 8px; font-size: var(--fs-xs); }

select.input { cursor: pointer; width: 100%; }
.text-preview { margin-top: 8px; border: 1px solid var(--line-2); border-radius: var(--r-lg); overflow: hidden; }
.text-preview summary { padding: 10px 12px; color: var(--text-2); font-size: var(--fs-sm); cursor: pointer; transition: background 0.12s; }
.text-preview summary:hover { background: var(--hover); }

.preview { padding: 12px 14px; background: var(--chat-bg); font-size: var(--fs-chat); border-top: 1px solid var(--line-2); }
.user-message-sample { display: flex; justify-content: flex-end; }
.sample-bubble { font-family: var(--font-chat); font-size: var(--fs-user); line-height: 1.6; padding: 9px 14px; border-radius: var(--r-bubble); background: var(--bubble-me); color: var(--bubble-me-text); }
.process-samples { display: grid; gap: 8px; }
.process-samples .blk { margin: 0; }
.input.mono { font-family: var(--font-code); font-size: var(--fs-sm); }
.input.num { width: 80px; }
.item:has(.input.num) .val { flex-basis: auto; }
.side-btn-row { display: flex; flex-direction: column; }
.side-btn-input { margin: -2px 0 8px; }
.foot { display: flex; align-items: center; flex: none; gap: 8px; padding: 12px 24px; border-top: 1px solid var(--line-2); }

@media (max-width: 520px) {
  .settings-mask { padding: 12px; }
  .head, .foot { padding-left: 16px; padding-right: 16px; }
  .body { padding: 0 16px; }
  .item { gap: 8px; }
  .item:has(.range) .label { flex-basis: 96px; }
  .seg button { padding: 5px 8px; }
}

.set-modal-enter-active, .set-modal-leave-active { transition: opacity 0.16s ease; }
.set-modal-enter-active .settings-modal, .set-modal-leave-active .settings-modal { transition: transform 0.18s var(--ease-out), opacity 0.16s ease; }
.set-modal-enter-from, .set-modal-leave-to { opacity: 0; }
.set-modal-enter-from .settings-modal, .set-modal-leave-to .settings-modal { opacity: 0; transform: translateY(-6px) scale(0.975); }
@media (prefers-reduced-motion: reduce) {
  .set-modal-enter-active, .set-modal-leave-active, .set-modal-enter-active .settings-modal, .set-modal-leave-active .settings-modal { transition: none; }
}
</style>
