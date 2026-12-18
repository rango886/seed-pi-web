// 真正的启动：样式、根组件、各种全局监听。由 main.js 在设置拉下来之后再加载
import { createApp } from 'vue';
import '@xterm/xterm/css/xterm.css';
import 'temml/dist/Temml-Local.css';
import './style.css';
import './github.css';
import App from './App.vue';
import './selection.css'; // 放在基础与组件样式之后，统一中性灰选中态
import { start } from './store.js';
import { startDiagramBinder } from './diagram.js';
import { startMdActions } from './md-actions.js';
import { startMediaBinder } from './media.js';
import { startLazyMediaBinder } from './lazy-media.js';

createApp(App).mount('#app');
startDiagramBinder();
startMediaBinder();
startLazyMediaBinder();
startMdActions();
start();
