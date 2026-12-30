// 界面设置：保存在 localStorage（实际存在后端，见 prefs.js），改了立刻生效（写到 <html> 的 CSS 变量上）
// 整体统一为参考 ChatGPT 的单色极简设计（仅明/暗/跟随系统，无主题色，正文固定 GitHub 排版）。
import { reactive, watch } from 'vue';
import { resetDiagramCache } from './util.js';

export const WENKAI_SCREEN = "'LXGW WenKai Screen', '霞鹜文楷 屏幕阅读版'";
export const WENKAI_MONO_SCREEN = "'LXGW WenKai Mono Screen', '霞鹜文楷等宽 屏幕阅读版'";
export const SYSTEM_FONT = "'Segoe UI', 'Helvetica Neue', Arial, 'PingFang SC', 'Microsoft YaHei UI', 'Noto Sans CJK SC', system-ui, sans-serif";
const GITHUB_FONT_OLD = "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif";
export const GITHUB_FONT = "'Segoe UI', 'Noto Sans', Helvetica, Arial, 'PingFang SC', 'Microsoft YaHei UI', 'Noto Sans CJK SC', system-ui, sans-serif";
export const GITHUB_MONO = `SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', ${WENKAI_MONO_SCREEN}, ui-monospace, monospace`;
export const GITHUB_CODE = "'Consolas'";
export const PI_FONT = "'Cascadia Code', 'Source Code Pro', Menlo, Consolas, 'DejaVu Sans Mono', ui-monospace, monospace";

export const DEFAULTS = {
  // 深浅色：仅一种极简 Codex 风格，支持浅色 / 深色 / 跟随系统
  theme: 'light', // light | dark | auto
  faviconBg: '#ffffff', // 网页标签页图标背景色（#RRGGBB）
  font: GITHUB_FONT,
  chatFont: '', // 空字符串表示跟随界面字体
  codeFont: GITHUB_CODE,
  radius: 10,
  chatWidth: 900,
  spacing: 1,
  fontSize: 14,
  userFontSize: 14,
  chatFontSize: 14,
  codeFontSize: 13,
  toolFontSize: 12,
  thinkingFontSize: 12,
  lineHeight: 1.6,
  letterSpacing: 0,
  paraGap: 0.65,
  // 行为
  sendKey: 'enter', // enter | ctrlEnter
  thinkingDisplay: 'collapsed', // collapsed | expanded
  toolsDisplay: 'collapsed',
  topStatus: true, // 顶栏右侧显示 token / 缓存 / 花费 / 上下文
  // 附件
  uploadDir: '{cwd}',
  uploadMaxMB: 500,
  keepAttachments: true,
  // 侧栏顶部按钮：隐藏后快捷键（Alt+N / Alt+T / Alt+Shift+N）照样能用
  newShow: true, // 侧栏显示「当前目录」按钮
  dirShow: true, // 侧栏显示「选择目录」按钮
  tempShow: true, // 侧栏显示「临时对话」按钮
  newLabel: '', // 侧栏「当前目录」按钮自定义文字（留空用默认）
  dirLabel: '', // 侧栏「选择目录」按钮自定义文字（留空用默认）
  tempLabel: '', // 侧栏「临时对话」按钮自定义文字（留空用默认）
  tempRoot: '{data}/temp',
  tempName: '{date}_{time}',
};

export const FAVICON_BG_PRESETS = [
  { label: '纯白（默认）', value: '#ffffff' },
  { label: '墨黑', value: '#171717' },
  { label: '钴蓝', value: '#2563eb' },
  { label: '翠绿', value: '#059669' },
  { label: '琥珀', value: '#d97706' },
  { label: '绯红', value: '#e11d48' },
  { label: '紫罗兰', value: '#7c3aed' },
  { label: '青色', value: '#0891b2' },
];

export function normalizeHexColor(v, fallback = DEFAULTS.faviconBg) {
  const s = String(v || '').trim();
  const short = /^#([0-9a-fA-F]{3})$/.exec(s);
  if (short) {
    const [r, g, b] = short[1];
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
  return fallback;
}

/** 按背景亮度自动选高对比度前景（浅底深字 / 深底白字） */
export function faviconFgOf(bg) {
  const hex = normalizeHexColor(bg);
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const yiq = (r * 299 + g * 587 + b * 114) / 1000;
  return yiq >= 150 ? '#171717' : '#ffffff';
}

export function buildFaviconDataUrl(bg) {
  const fill = normalizeHexColor(bg);
  const fg = faviconFgOf(fill);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 32 32" shape-rendering="geometricPrecision"><rect width="32" height="32" rx="8" fill="${fill}"/><path fill="${fg}" d="M6 14C6 10 8 8 12 8H26V12H22V18C22 19.5 22.5 20 24 20H26V24H24C20 24 18 22 18 18V12H14V15C14 19 13.5 21.5 12 24H8C9.5 21 10 18.5 10 15V12C8.5 12 7 12.5 6 14Z"/></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export const FONT_PRESETS = [
  { label: '系统默认', value: SYSTEM_FONT },
  { label: 'GitHub 默认', value: GITHUB_FONT },
  { label: 'pi 等宽（原版）', value: PI_FONT },
  { label: '霞鹜文楷屏幕阅读版 LXGW WenKai Screen', value: WENKAI_SCREEN },
  { label: '霞鹜文楷 LXGW WenKai', value: "'LXGW WenKai'" },
  { label: '苹方 PingFang SC', value: "'PingFang SC'" },
  { label: '微软雅黑 Microsoft YaHei', value: "'Microsoft YaHei'" },
  { label: '微软雅黑 UI Microsoft YaHei UI', value: "'Microsoft YaHei UI'" },
  { label: 'Segoe UI', value: "'Segoe UI'" },
  { label: 'Noto Sans', value: "'Noto Sans'" },
  { label: 'Noto Sans CJK SC', value: "'Noto Sans CJK SC'" },
];

export const MONO_PRESETS = [
  { label: '系统默认等宽', value: GITHUB_MONO },
  { label: 'pi 等宽（原版）', value: PI_FONT },
  { label: '霞鹜文楷等宽屏幕阅读版 LXGW WenKai Mono Screen', value: WENKAI_MONO_SCREEN },
  { label: '霞鹜文楷等宽 LXGW WenKai Mono', value: "'LXGW WenKai Mono'" },
  { label: 'Cascadia Mono', value: "'Cascadia Mono'" },
  { label: 'Consolas', value: "'Consolas'" },
  { label: 'SF Mono', value: "'SF Mono'" },
  { label: 'Menlo', value: "'Menlo'" },
  { label: 'JetBrains Mono', value: "'JetBrains Mono'" },
  { label: 'Fira Code', value: "'Fira Code'" },
];

const KEY = 'seed-pi-web-settings';
export const VER = 25; // v25：统一为 Codex 单色极简风格，移除多风格/主题色/多排版，默认圆角对齐 Codex (10px)。
let saved = {};
try {
  saved = JSON.parse(localStorage.getItem(KEY) || '{}');
} catch {}
const oldVer = saved.__v || 1;
if (oldVer < 2) {
  if (saved.font === "'Sarasa Term SC'") delete saved.font;
}
if (oldVer < 3) delete saved.avatars;
if (oldVer < 4) delete saved.radius;
if (oldVer < 6) delete saved.userBubble;
if (oldVer < 7) {
  const oldSys = "system-ui, -apple-system, 'PingFang SC', 'Microsoft YaHei UI', 'Noto Sans CJK SC', sans-serif";
  if (saved.font === oldSys) delete saved.font;
  if (saved.codeFont === oldSys) delete saved.codeFont;
}
if (oldVer < 8) {
  if (saved.font === GITHUB_FONT_OLD) saved.font = SYSTEM_FONT;
  if (saved.codeFont === GITHUB_FONT_OLD) saved.codeFont = GITHUB_MONO;
}
if (oldVer < 9) {
  const gone = { "'Sarasa Term SC'": GITHUB_MONO, "'Sarasa Mono SC'": GITHUB_MONO, "'Sarasa Gothic SC'": SYSTEM_FONT, "'Sarasa UI SC'": SYSTEM_FONT };
  if (saved.font in gone) saved.font = gone[saved.font];
  if (saved.codeFont in gone) saved.codeFont = gone[saved.codeFont];
}
if (oldVer < 10) {
  const oldSys = "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI', 'Noto Sans CJK SC', system-ui, sans-serif";
  if (saved.font === oldSys) delete saved.font;
}
if (oldVer < 11) {
  const oldMono = "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace";
  if (saved.codeFont === oldMono) delete saved.codeFont;
}
if (oldVer < 12) {
  if (saved.font === GITHUB_FONT_OLD) saved.font = GITHUB_FONT;
  if (saved.codeFont === GITHUB_MONO) saved.codeFont = GITHUB_CODE;
}
if (oldVer < 13) delete saved.showUsage;
if (oldVer < 16) {
  const oldSystem = `-apple-system, BlinkMacSystemFont, 'Segoe UI', ${WENKAI_SCREEN}, 'PingFang SC', 'Microsoft YaHei UI', 'Noto Sans CJK SC', system-ui, sans-serif`;
  const oldMono = `ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', ${WENKAI_MONO_SCREEN}, monospace`;
  const oldPi = "ui-monospace, 'Cascadia Code', 'Source Code Pro', Menlo, Consolas, 'DejaVu Sans Mono', monospace";
  const replacements = new Map([[oldSystem, SYSTEM_FONT], [`'PingFang SC', ${GITHUB_FONT_OLD}`, GITHUB_FONT], [oldMono, GITHUB_MONO], [oldPi, PI_FONT]]);
  for (const key of ['font', 'chatFont', 'codeFont']) {
    if (replacements.has(saved[key])) saved[key] = replacements.get(saved[key]);
  }
  saved.chatFont ??= '';
  saved.chatFontSize ??= saved.fontSize ?? DEFAULTS.fontSize;
}
if (oldVer < 17) {
  const oldSize = saved.fontSize ?? DEFAULTS.fontSize;
  const blockSize = saved.uiStyle === 'pi' ? oldSize : oldSize - 2;
  saved.toolFontSize ??= blockSize;
  saved.thinkingFontSize ??= blockSize;
}
if (oldVer < 18) {
  saved.userFontSize ??= saved.chatFontSize ?? DEFAULTS.chatFontSize;
}
if (oldVer < 19) delete saved.showUsage;
if (oldVer < 24 && saved.uploadDir === '{tmp}/seed-pi-web/{session}') delete saved.uploadDir;
if (oldVer < 25) {
  // 旧预设默认圆角 4/6 升级到 Codex 默认圆角 10；用户手工调到其他值的保留
  if (saved.radius === 6 || saved.radius === 4) delete saved.radius;
}
if (saved.topStatus === undefined && saved.statusBar === 'hidden') saved.topStatus = false;
if (typeof saved.topStatus !== 'boolean') delete saved.topStatus;
if (saved.faviconBg !== undefined) saved.faviconBg = normalizeHexColor(saved.faviconBg);
delete saved.showUsage;
delete saved.statusBar;
delete saved.statusDivider;
for (const [key, oldKey] of [['thinkingDisplay', 'thinkingOpen'], ['toolsDisplay', 'toolsOpen']]) {
  if (!['collapsed', 'expanded'].includes(saved[key])) {
    saved[key] = saved[key] === undefined && saved[oldKey] === true ? 'expanded' : 'collapsed';
  }
  delete saved[oldKey];
}
delete saved.hoverBox;
delete saved.showMeta;
delete saved.uiStyle;
delete saved.accent;
delete saved.mdStyle;
delete saved.__v;

export const UI = reactive({ ...DEFAULTS, ...saved });
export const view = reactive({
  settingsOpen: false,
  searchOpen: false, // 居中搜索会话弹窗
  dark: false,
  menu: null, // 输入框上方的弹出菜单：'model' | 'thinking'
  side: localStorage.getItem('seed-pi-web-side') !== '0',
  drawer: false,
  mobile: false,
  ctx: null, // 右键菜单 { x, y, items }
  panel: null, // 右边的浮动侧栏：'files' | 'agents' | null
  lightbox: null,
});

export function togglePanel(name) {
  view.panel = view.panel === name ? null : name;
}

export function openLightbox(list, i = 0) {
  if (!list?.length) return;
  view.lightbox = { list, i: Math.min(Math.max(i, 0), list.length - 1) };
}

export function stepLightbox(d) {
  const lb = view.lightbox;
  if (lb) lb.i = (lb.i + d + lb.list.length) % lb.list.length;
}

const narrow = window.matchMedia('(max-width: 768px)');
const onNarrow = () => {
  view.mobile = narrow.matches;
  if (!view.mobile) view.drawer = false;
};
narrow.addEventListener('change', onNarrow);
onNarrow();

export function toggleSide(v) {
  if (view.mobile) view.drawer = v ?? !view.drawer;
  else {
    view.side = v ?? !view.side;
    localStorage.setItem('seed-pi-web-side', view.side ? '1' : '0');
  }
}
export const closeDrawer = () => view.mobile && (view.drawer = false);

export function openMenu(x, y, items) {
  view.ctx = { x, y, items };
}

export function resetSettings() {
  Object.assign(UI, DEFAULTS);
}

const FALLBACK = `'PingFang SC', 'Microsoft YaHei UI', 'Noto Sans CJK SC', ${WENKAI_SCREEN}, system-ui, sans-serif`;
const MONO_FALLBACK = `'Cascadia Mono', Consolas, 'Liberation Mono', ${WENKAI_MONO_SCREEN}, 'Noto Sans Mono CJK SC', ui-monospace, monospace`;
const GENERIC_FONTS = new Set(['-apple-system', 'blinkmacsystemfont', 'system-ui', 'ui-sans-serif', 'ui-serif', 'ui-monospace', 'ui-rounded', 'sans-serif', 'serif', 'monospace', 'cursive', 'fantasy', 'math', 'fangsong']);

export function buildFontStack(font, mono = false) {
  const names = [], generic = [], seen = new Set();
  const tokens = `${font || (mono ? GITHUB_CODE : SYSTEM_FONT)}, ${mono ? MONO_FALLBACK : FALLBACK}`.match(/(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^,'"])+/g) || [];
  for (const token of tokens) {
    const value = token.trim();
    const isGeneric = GENERIC_FONTS.has(value.toLowerCase());
    const key = (isGeneric ? 'generic:' : 'font:') + value.replace(/^(['"])(.*)\1$/, '$2').toLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    (isGeneric ? generic : names).push(value);
  }
  return [...names, ...generic].join(', ');
}
const mql = window.matchMedia('(prefers-color-scheme: dark)');

let lastFontKey = '';
let lastFaviconBg = '';

function applyFavicon(bg) {
  if (typeof document === 'undefined' || !document.head) return;
  const fill = normalizeHexColor(bg);
  if (fill === lastFaviconBg) return;
  lastFaviconBg = fill;
  let link = document.querySelector('link[rel~="icon"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    link.type = 'image/svg+xml';
    document.head.appendChild(link);
  }
  link.type = 'image/svg+xml';
  link.href = buildFaviconDataUrl(fill);
}

function apply() {
  const r = document.documentElement;
  const dark = UI.theme === 'dark' || (UI.theme === 'auto' && mql.matches);
  view.dark = dark;
  r.dataset.theme = dark ? 'dark' : 'light';
  applyFavicon(UI.faviconBg);
  const set = (k, v) => r.style.setProperty(k, v);
  const font = buildFontStack(UI.font);
  const chatFont = buildFontStack(UI.chatFont || UI.font);
  const codeFont = buildFontStack(UI.codeFont, true);
  set('--font', font);
  set('--font-chat', chatFont);
  set('--font-code', codeFont);
  set('--fs', UI.fontSize + 'px');
  set('--fs-user', UI.userFontSize + 'px');
  set('--fs-chat', UI.chatFontSize + 'px');
  set('--fs-code', UI.codeFontSize + 'px');
  set('--fs-tool', UI.toolFontSize + 'px');
  set('--fs-thinking', UI.thinkingFontSize + 'px');
  set('--lh', String(UI.lineHeight));
  set('--ls', UI.letterSpacing + 'px');
  set('--para', UI.paraGap + 'em');
  set('--r', UI.radius + 'px');
  set('--s', String(UI.spacing));
  set('--chat-w', UI.chatWidth ? UI.chatWidth + 'px' : '100%');
  const fontKey = `${chatFont}|${codeFont}|${UI.chatFontSize}`;
  if (fontKey !== lastFontKey) {
    lastFontKey = fontKey;
    resetDiagramCache();
  }
}

watch(UI, () => {
  localStorage.setItem(KEY, JSON.stringify({ ...UI, __v: VER }));
  apply();
});
mql.addEventListener('change', apply);
apply();
