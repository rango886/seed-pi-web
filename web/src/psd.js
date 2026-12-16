// PSD 预览解码：按需懒加载 ag-psd，不增加首屏体积。
const MEMORY_LIMIT = 512 * 1024 * 1024;
const MAX_PREVIEW_DIM = 4096;

/** 把可见图层按从底到顶的顺序画到画布上（部分 PSD 保存时没带合成图时兜底用） */
function compositeLayers(psd, createCanvas) {
  if (!psd.width || !psd.height || !psd.children?.length) return null;
  const canvas = createCanvas(psd.width, psd.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  let drew = false;
  const draw = (layers, parentAlpha) => {
    for (const layer of layers) {
      if (layer.hidden) continue;
      const opacity = (layer.opacity ?? 1) * parentAlpha;
      if (opacity <= 0) continue;
      if (layer.children?.length) {
        draw(layer.children, opacity);
      } else if (layer.canvas) {
        ctx.save();
        ctx.globalAlpha = opacity;
        ctx.drawImage(layer.canvas, layer.left || 0, layer.top || 0);
        ctx.restore();
        drew = true;
      }
    }
  };
  draw(psd.children, 1);
  return drew ? canvas : null;
}

/** 特别大的图按比例缩到 MAX_PREVIEW_DIM 以内，避免导出 PNG 过慢或占用过多内存 */
function fitCanvas(src, createCanvas, maxDim = MAX_PREVIEW_DIM) {
  const { width, height } = src;
  if (!width || !height) return src;
  const scale = Math.min(1, maxDim / Math.max(width, height));
  if (scale >= 1) return src;
  const out = createCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  const ctx = out.getContext('2d');
  if (!ctx) return src;
  ctx.drawImage(src, 0, 0, out.width, out.height);
  return out;
}

function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('无法生成预览图片'))), 'image/png');
  });
}

const defaultCanvas = (w, h) => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
};

/** 解码 PSD 二进制为画布和尺寸信息（优先合成图，缺失或失败时回退图层合成或缩略图） */
export async function decodePsdCanvas(buffer, { createCanvas = defaultCanvas, maxDim = MAX_PREVIEW_DIM } = {}) {
  const { readPsd } = await import('ag-psd');
  const baseOpts = { skipThumbnail: true, skipLinkedFilesData: true, imageResourcesWhitelist: [], totalMemoryLimit: MEMORY_LIMIT };
  let psd = null;
  let canvas = null;
  let firstError = null;
  try {
    psd = readPsd(buffer, { ...baseOpts, skipLayerImageData: true });
    canvas = psd.canvas || null;
  } catch (e) {
    firstError = e;
  }
  if (!canvas) {
    try {
      psd = readPsd(buffer, { ...baseOpts, skipCompositeImageData: true });
      canvas = compositeLayers(psd, createCanvas);
    } catch (e) {
      firstError ||= e;
    }
  }
  if (!canvas) {
    try {
      const withThumb = readPsd(buffer, { skipLayerImageData: true, skipCompositeImageData: true, skipLinkedFilesData: true, totalMemoryLimit: MEMORY_LIMIT });
      psd ||= withThumb;
      canvas = withThumb.imageResources?.thumbnail || null;
    } catch (e) {
      firstError ||= e;
    }
  }
  if (!canvas) throw firstError || new Error('这个 PSD 文件没有可预览的图像数据');
  return { canvas: fitCanvas(canvas, createCanvas, maxDim), width: psd?.width || canvas.width, height: psd?.height || canvas.height };
}

/** 解码 PSD 二进制为可直接放进 <img> 的 Object URL，调用方负责 revoke */
export async function renderPsdUrl(buffer, opts) {
  const { canvas, width, height } = await decodePsdCanvas(buffer, opts);
  const blob = await canvasToBlob(canvas);
  const url = URL.createObjectURL(blob);
  return { url, width, height, revoke: () => URL.revokeObjectURL(url) };
}
