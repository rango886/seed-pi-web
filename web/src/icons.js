// 界面图标来自 Lucide（https://lucide.dev），品牌标志单独使用 /pi.svg。
// 只按名字引入用到的图标，打包时其余的会被 tree-shake 掉。
// Vue 组件里用 <Icon name="..." />；v-html / 字符串拼出来的 DOM（播放器、图示工具条）用 iconSvg()。
// 两边读的是同一份数据、同一套描边规则，所以看起来一定一致。
import {
  Archive, ArchiveRestore, ArrowDown, ArrowDownWideNarrow, ArrowUp, AtSign, Box, Braces, ChartColumn, Check,
  ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Circle, Clock, Code, Copy, CopyX, Cpu, Download, Ellipsis, ExternalLink, Eye,
  File, FileArchive, FileCode, FileDiff, FileImage, FileJson, FileLock, FileTerminal, FileText, FileVideo, Folder, FolderPlus,
  GitFork, Globe, History, Image, Info, Keyboard, Layers, Lightbulb, Link, List, ListFilter, ListTree, Lock, Maximize,
  Maximize2, MessageCircle, MessageSquareDashed, Minimize, Minimize2, Minus, Network, PanelLeft, Pause, PenLine, Pin, PinOff,
  Play, Plus, Power, Puzzle, RotateCw, Search, Settings, Share, SlidersHorizontal, Square, SquarePen, SquareTerminal, Star,
  Trash2, Volume2, VolumeX, Workflow, X, Clapperboard,
} from 'lucide';

// 项目内的语义名 → Lucide 图标。改图标只改这里。
export const ICONS = {
  // 通用操作
  plus: Plus,
  minus: Minus,
  close: X,
  check: Check,
  edit: PenLine,
  copy: Copy,
  trash: Trash2,
  search: Search,
  filter: ListFilter,
  sort: ArrowDownWideNarrow,
  sliders: SlidersHorizontal,
  more: Ellipsis,
  refresh: RotateCw,
  preview: Eye,
  diff: FileDiff,
  download: Download,
  export: Share,
  link: Link,
  'external-link': ExternalLink,
  power: Power,
  settings: Settings,
  info: Info,
  keyboard: Keyboard,
  star: Star,
  pin: Pin,
  'pin-off': PinOff,
  lock: Lock,
  at: AtSign,
  clock: Clock,
  history: History,
  globe: Globe,
  chart: ChartColumn,
  cpu: Cpu,
  model: Box,
  skills: Layers,
  extensions: Puzzle,
  bulb: Lightbulb,
  circle: Circle,
  // 方向 / 折叠
  chevron: ChevronRight,
  'chevron-left': ChevronLeft,
  'chevron-up': ChevronUp,
  'chevron-down': ChevronDown,
  caret: ChevronDown,
  up: ArrowUp,
  down: ArrowDown,
  expand: Maximize2,
  collapse: Minimize2,
  compress: Minimize2,
  fullscreen: Maximize,
  'exit-fullscreen': Minimize,
  // 会话 / 布局
  chat: MessageCircle,
  newchat: SquarePen,
  tempchat: MessageSquareDashed,
  sidebar: PanelLeft,
  list: List,
  branch: Network,
  branching: ListTree,
  fork: GitFork,
  archive: Archive,
  unarchive: ArchiveRestore,
  closeall: CopyX,
  terminal: SquareTerminal,
  folder: Folder,
  folderplus: FolderPlus,
  // 文件类型（iconOf 返回这些）
  file: File,
  image: Image,
  code: Code,
  data: Braces,
  doc: FileText,
  media: Clapperboard,
  'file-image': FileImage,
  'file-code': FileCode,
  'file-data': FileJson,
  'file-doc': FileText,
  'file-terminal': FileTerminal,
  'file-archive': FileArchive,
  'file-media': FileVideo,
  'file-lock': FileLock,
  // 媒体 / 图示
  play: Play,
  pause: Pause,
  stop: Square,
  volume: Volume2,
  mute: VolumeX,
  diagram: Workflow,
};

// 这些图标按惯例是实心的（播放、暂停、停止、收藏）
export const SOLID = new Set(['play', 'pause', 'stop']);

/**
 * 描边粗细：让屏幕上的实际线宽固定在 ~1.5px，不随图标尺寸忽粗忽细
 * （Lucide 的 absoluteStrokeWidth 思路），再夹一下避免极端尺寸失真。
 */
export function strokeFor(size, weight = 1.5) {
  const px = Number(size) || 16;
  return +Math.min(2.5, Math.max(1.6, (weight * 24) / px)).toFixed(3);
}

export const iconNode = (name) => ICONS[name] || null;

const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** 字符串版本，给 v-html / innerHTML 用 */
export function iconSvg(name, { size = 16, cls = '', weight } = {}) {
  const node = ICONS[name];
  if (!node) return '';
  const solid = SOLID.has(name);
  const children = node
    .map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${esc(v)}"`).join(' ')}/>`)
    .join('');
  return (
    `<svg class="icon${cls ? ' ' + esc(cls) : ''}" xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" ` +
    `fill="${solid ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="${strokeFor(size, weight)}" ` +
    `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${children}</svg>`
  );
}
