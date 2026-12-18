// 顶部栏右侧“⋯”菜单：精简重构，去除与页面已有入口重复的冗余项，对齐 Codex 轻盈风格。
import {
  S,
  renameSession,
  cloneSession,
  compact,
  exportHtml,
  showSessionInfo,
  copyLast,
  restartAgent,
  openTerminal,
  toggleTerminal,
  termIdOf,
  closeAllTabs,
  quitAgent,
  BUILTINS,
} from './store.js';
import { view, togglePanel, UI } from './settings.js';

const hotkeys = () => BUILTINS.find((b) => b.name === 'hotkeys').run();

export function openModelMenu() {
  S.activeTab = 'chat';
  view.menu = 'model';
}

/** 精简后的主菜单 */
export function mainMenu({ compact: narrow = false } = {}) {
  const idle = !S.running;
  const runningAgents = S.agents.filter((a) => a.running).length;
  return [
    { label: '重命名对话', icon: 'edit', run: () => renameSession() },
    { label: '压缩上下文', icon: 'compress', run: () => compact(), disabled: !idle },
    {
      label: '会话操作',
      icon: 'list',
      children: [
        { label: '复制为新对话', icon: 'fork', run: cloneSession, disabled: !idle },
        { label: '复制最后一条回复', icon: 'copy', run: copyLast },
        { label: '导出 HTML', icon: 'export', run: () => exportHtml() },
        '-',
        { label: '会话信息', icon: 'info', run: showSessionInfo },
      ],
    },
    '-',
    narrow && { label: '文件面板', icon: 'folder', key: 'Ctrl+E', check: view.panel === 'files', run: () => togglePanel('files') },
    narrow && S.info.terminal && { label: '终端', icon: 'terminal', key: 'Ctrl+`', check: !!termIdOf(S.activeTab), run: toggleTerminal },
    {
      label: '进程列表',
      icon: 'cpu',
      hint: runningAgents ? `${runningAgents} 运行中` : '',
      check: view.panel === 'agents',
      run: () => togglePanel('agents'),
    },
    {
      label: 'pi 进程',
      icon: 'refresh',
      children: [
        { label: '重新加载（扩展/技能/设置）', icon: 'refresh', run: restartAgent },
        { label: '在终端里打开 pi', icon: 'terminal', run: () => openTerminal({ command: 'pi', title: 'pi' }) },
        '-',
        { label: '关闭当前 pi 进程', icon: 'power', run: quitAgent, danger: true },
      ],
    },
    (S.tabs.length || S.terms.length) && { label: '关闭全部标签页', icon: 'closeall', run: () => closeAllTabs() },
    '-',
    { label: '顶栏显示用量', icon: 'chart', check: UI.topStatus, run: () => (UI.topStatus = !UI.topStatus) },
    { label: '快捷键', icon: 'keyboard', run: hotkeys },
    { label: '界面设置', icon: 'settings', key: 'Ctrl+,', run: () => (view.settingsOpen = true) },
  ].filter(Boolean);
}
