// 只为正文小演示补默认值。低优先级层让页面自己的样式优先，文件和源码预览保持原貌。
const demoStyle = `<style>@layer seed-demo {
  body { margin: 14px 16px; font: 14px/1.55 'Segoe UI', 'Microsoft YaHei UI', system-ui, sans-serif; color: light-dark(#171717, #ececec); }
  button, input, select, textarea { font: inherit; color: inherit; accent-color: currentColor; }
  button, select, textarea, input:not([type]), input:is([type=text],[type=number],[type=search]) {
    padding: 5px 10px; border: 1px solid color-mix(in srgb, currentColor 13%, transparent); border-radius: 8px; background: transparent;
  }
  button { cursor: pointer; font-size: 13px; }
  button:enabled:hover { background: color-mix(in srgb, currentColor 5%, transparent); }
  button:disabled { opacity: .45; cursor: default; }
  input[type=range] { cursor: pointer; min-width: 0; }
  @supports selector(input::-webkit-slider-runnable-track) {
    input[type=range] { appearance: none; height: 18px; background: transparent; }
    input[type=range]::-webkit-slider-runnable-track { height: 4px; border-radius: 4px; background: color-mix(in srgb, currentColor 11%, transparent); }
    input[type=range]::-webkit-slider-thumb { margin-top: -6px; }
  }
  output { font-variant-numeric: tabular-nums; }
}</style>`;

// 所有预览入口共用权限：允许用户点击后锁定鼠标，不授予父页面的同源权限。
export const PREVIEW_SANDBOX = 'allow-scripts allow-pointer-lock';

// 只用于沙箱预览。保存和复制始终使用原文，绝不把临时地址写进导出文件。
export function previewDocument(source, assets, dark = false, inlineDemo = false) {
  // 正文和文件预览都允许 HTTPS 资源与跨站请求；本地相对路径仍由临时授权地址解析。
  const resources = assets ? `${assets} https:` : 'https:';
  const policy = [
    "default-src 'none'", "object-src 'none'", "form-action 'none'", "frame-src 'none'", "worker-src 'none'",
    `base-uri ${assets || "'none'"}`, 'connect-src http: https: ws: wss:',
    `script-src 'unsafe-inline' ${resources}`, `style-src 'unsafe-inline' ${resources}`,
    ...['img', 'font', 'media'].map((type) => `${type}-src data: blob: ${resources}`),
  ].join('; ');
  const head = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">` +
    '<meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    (assets ? `<base href="${assets}">` : '') +
    `<style>:root{color-scheme:${dark ? 'dark' : 'light'}}${inlineDemo ? '' : 'body{font-family:system-ui,sans-serif}'}</style>` +
    (inlineDemo ? demoStyle : '') +
    `<script>addEventListener('DOMContentLoaded',()=>{
      let last=0;
      const measure=()=>{
        const body=document.body, box=body.getBoundingClientRect();
        const height=Math.ceil(Math.max(box.bottom+parseFloat(getComputedStyle(body).marginBottom||0),box.top+body.scrollHeight));
        if(height!==last){last=height;parent.postMessage({type:'seed-preview-size',height},'*')}
      };
      new ResizeObserver(measure).observe(document.body);addEventListener('load',measure);measure();
    });<\/script>`;
  // 始终先应用 CSP，再解析任何用户内容；浏览器会合并后续 html/head/body 标签。
  return '<!doctype html>' + head + source.replace(/^\s*<!doctype\s+html\s*>/i, '');
}

// 不能直接在同源窗口写入模型 HTML，独立标签也必须保留相同的隔离。
export function openPreviewTab(doc, title) {
  const tab = window.open('about:blank', '_blank');
  if (!tab) throw new Error('浏览器拦截了新标签页');
  tab.opener = null;
  tab.document.title = title;
  const frame = tab.document.createElement('iframe');
  frame.setAttribute('sandbox', PREVIEW_SANDBOX);
  frame.referrerPolicy = 'no-referrer';
  frame.title = title;
  frame.style.cssText = 'position:fixed;inset:0;border:none;width:100%;height:100%';
  frame.srcdoc = doc;
  tab.document.body.appendChild(frame);
}
