// v-html 会在流式更新时重建整段 DOM，让代码块/图的工具条反复淡入，也丢掉交互状态。
// 代码块复用节点；图和播放器内部由各自的绑定器接管，流式更新不碰它们的运行时状态。
function prepareMedia(root) {
  for (const media of root.querySelectorAll('video, audio')) {
    let host = media.parentElement;
    if (!host?.classList.contains('md-media')) {
      host = document.createElement('span');
      host.className = 'md-media';
      media.before(host);
      host.appendChild(media);
    }
    // preload 在流式结束时会改变，不属于资源身份；其他声明（source/track/poster 等）变了则重建。
    const attrs = [...media.attributes]
      .filter((a) => a.name !== 'preload')
      .map((a) => [a.name, a.value])
      .sort(([a], [b]) => a.localeCompare(b));
    host.setAttribute('data-media-key', JSON.stringify([media.localName, attrs, media.innerHTML]));
  }
}

const stateKey = (el) => el.getAttribute('data-html-key') || el.getAttribute('data-dgm-key') || el.getAttribute('data-media-key');

function patchChildren(parent, next) {
  let current = parent.firstChild;
  for (const node of [...next.childNodes]) {
    if (!current) {
      parent.appendChild(node);
      continue;
    }
    const following = current.nextSibling;
    if (current.nodeType !== node.nodeType || current.nodeName !== node.nodeName) {
      parent.replaceChild(node, current);
    } else if (node.nodeType === 1) {
      const key = stateKey(node);
      const oldKey = stateKey(current);
      if ((key || oldKey) && key !== oldKey) {
        // 源码/字体变了，连容器一起换掉，让图绑定器重新初始化缩放。
        parent.replaceChild(node, current);
      } else if (node.hasAttribute('data-media-key')) {
        // 保留播放器和控件，只在流式结束时恢复元数据预加载。
        const media = current.querySelector('video, audio');
        const preload = node.querySelector('video, audio')?.getAttribute('preload');
        if (media && preload !== null && media.getAttribute('preload') !== preload) media.setAttribute('preload', preload);
      } else if (node.localName === 'img' && node.hasAttribute('data-lazy-src') && current.getAttribute('data-lazy-src') === node.getAttribute('data-lazy-src')) {
        // 已由 lazy-media.js 接管/加载的图片在流式补丁时保留当前 src 和加载态，不闪回占位图。
        for (const name of ['alt', 'title']) {
          const val = node.getAttribute(name);
          if (val === null) current.removeAttribute(name);
          else if (current.getAttribute(name) !== val) current.setAttribute(name, val);
        }
      } else if (!key) {
        const keepCopyLabel = node.hasAttribute('data-copy') && current.hasAttribute('data-copy');
        for (const attr of [...current.attributes]) {
          if (!node.hasAttribute(attr.name)) current.removeAttribute(attr.name);
        }
        for (const attr of [...node.attributes]) {
          if (current.getAttribute(attr.name) !== attr.value) current.setAttribute(attr.name, attr.value);
        }
        // “已复制”的文字和恢复计时器由 md-actions.js 管，不随流式内容重置。
        if (!keepCopyLabel) patchChildren(current, node);
      }
    } else if (current.nodeValue !== node.nodeValue) {
      current.nodeValue = node.nodeValue;
    }
    current = following;
  }
  while (current) {
    const following = current.nextSibling;
    current.remove();
    current = following;
  }
}

// 只挂载一次。重绘图表、继续流式写后面的段落时不碰已经运行的 iframe。
let renderPreview;
export function setPreviewRenderer(render) { renderPreview = render; }
const mounted = new WeakMap();
function syncPreviews(el, nodes) {
  const previous = mounted.get(el) || new Set();
  for (const host of previous) if (!nodes.has(host)) renderPreview(host, null);
  for (const host of nodes) {
    if (previous.has(host)) continue;
    const key = host.getAttribute('data-html-key');
    renderPreview(host, JSON.parse(decodeURIComponent(key.slice(key.indexOf(':') + 1))));
  }
  mounted.set(el, nodes);
}
function update(el, { value, oldValue }) {
  if (value === oldValue) return;
  const hasState = !!el.querySelector('pre.code, [data-html-key], [data-dgm-key], [data-media-key], img[data-lazy-src]');
  // 没有代码块、图、懒加载图片和播放器的普通 Markdown 不需要解析第二遍。
  if (!hasState && !/<(?:video|audio)\b|data-html-key=/i.test(value || '')) {
    el.innerHTML = value || '';
    return;
  }
  const template = document.createElement('template');
  template.innerHTML = value || '';
  prepareMedia(template.content);
  if (hasState) patchChildren(el, template.content);
  else el.replaceChildren(template.content);
  if (renderPreview && (mounted.has(el) || value?.includes('data-html-key='))) {
    syncPreviews(el, new Set(el.querySelectorAll('[data-html-key]')));
  }
}

// 输入必须是 renderMarkdown 返回的已净化 HTML，不能直接传模型原文。
export const vMarkdownHtml = { mounted: update, updated: update, beforeUnmount: (el) => syncPreviews(el, new Set()) };
