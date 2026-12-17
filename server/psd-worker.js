// PSD 后端预览解码器（可独立导入，也可在 Worker Thread 中运行，不阻塞主事件循环）。
//
// 核心提速：百 MB 级的 PSD 里 85%~95% 都是图层数据。
// 按 PSD/PSB 二进制结构跳过图层段，直接 seek 到文件末尾的合成图（Composite Image）解码、
// 按比例缩放并编码为 PNG；仅在文件不含合成图时才回退到图层合成或内置 JPEG 缩略图。
import fs from 'node:fs/promises';
import zlib from 'node:zlib';
import { isMainThread, parentPort } from 'node:worker_threads';
import { initializeCanvas, readPsd, getCompositeImageData } from 'ag-psd';

const MEMORY_LIMIT = 512 * 1024 * 1024;
const MAX_LAYER_FALLBACK_BYTES = 256 * 1024 * 1024;
const MAX_RESOURCES_READ_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_DIM = 4096;
const DEFAULT_MAX_PIXELS = 4_000_000;

// ag-psd 在 Node 环境用 useImageData 时仍会通过 createImageData 分配像素缓冲
initializeCanvas(
  (w, h) => ({ width: w, height: h }),
  (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
);

// ---------- 极简无依赖 PNG 编码（使用 Node 内置 C++ zlib） ----------
const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = data.length;
  const out = Buffer.allocUnsafe(12 + len);
  out.writeUInt32BE(len, 0);
  out.write(type, 4, 4, 'ascii');
  if (len) data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + len)), 8 + len);
  return out;
}

export function encodePng(rgba, width, height) {
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.allocUnsafe(height * (stride + 1));
  const src = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  for (let y = 0; y < height; y++) {
    const dstOff = y * (stride + 1);
    raw[dstOff] = 0; // filter: None（压缩速度最快）
    src.copy(raw, dstOff + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 1 });
  return Buffer.concat([PNG_SIG, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

// ---------- 像素位深归一化 & 面积平均缩放 ----------
function toRgba8(imageData) {
  const { width, height, data } = imageData;
  if (data instanceof Uint8ClampedArray) return { width, height, data };
  if (data instanceof Uint8Array) return { width, height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength) };
  const out = new Uint8ClampedArray(width * height * 4);
  if (data instanceof Uint16Array) {
    for (let i = 0; i < out.length; i++) out[i] = data[i] >>> 8;
  } else {
    // Float32Array (32-bit HDR): clamp [0, 1] -> [0, 255]
    for (let i = 0; i < out.length; i++) {
      const v = data[i];
      out[i] = v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255);
    }
  }
  return { width, height, data: out };
}

export function downsampleRgba(src, srcW, srcH, maxDim = DEFAULT_MAX_DIM, maxPixels = DEFAULT_MAX_PIXELS) {
  if (!srcW || !srcH) return { data: src, width: srcW, height: srcH };
  let scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  if (maxPixels > 0 && srcW * srcH * scale * scale > maxPixels) {
    scale = Math.min(scale, Math.sqrt(maxPixels / (srcW * srcH)));
  }
  if (scale >= 1) return { data: src, width: srcW, height: srcH };
  const dstW = Math.max(1, Math.round(srcW * scale));
  const dstH = Math.max(1, Math.round(srcH * scale));
  const dst = new Uint8ClampedArray(dstW * dstH * 4);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;

  for (let y = 0; y < dstH; y++) {
    const sy0 = Math.floor(y * scaleY);
    const sy1 = Math.max(sy0 + 1, Math.min(srcH, Math.ceil((y + 1) * scaleY)));
    for (let x = 0; x < dstW; x++) {
      const sx0 = Math.floor(x * scaleX);
      const sx1 = Math.max(sx0 + 1, Math.min(srcW, Math.ceil((x + 1) * scaleX)));
      let r = 0, g = 0, b = 0, a = 0, aWeight = 0, count = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        let idx = (sy * srcW + sx0) * 4;
        for (let sx = sx0; sx < sx1; sx++, idx += 4) {
          const alpha = src[idx + 3];
          a += alpha;
          if (alpha) {
            r += src[idx] * alpha;
            g += src[idx + 1] * alpha;
            b += src[idx + 2] * alpha;
            aWeight += alpha;
          }
          count++;
        }
      }
      const di = (y * dstW + x) * 4;
      const outA = Math.round(a / count);
      dst[di + 3] = outA;
      if (aWeight > 0) {
        dst[di] = Math.round(r / aWeight);
        dst[di + 1] = Math.round(g / aWeight);
        dst[di + 2] = Math.round(b / aWeight);
      }
    }
  }
  return { data: dst, width: dstW, height: dstH };
}

// ---------- 纯 JS 图层合成（仅在 PSD 无合成图时兜底） ----------
function compositeLayerImageData(psd) {
  const w = psd.width;
  const h = psd.height;
  if (!w || !h || !psd.children?.length) return null;
  const out = new Uint8ClampedArray(w * h * 4);
  let drew = false;

  const draw = (layers, parentAlpha) => {
    for (const layer of layers) {
      if (layer.hidden) continue;
      const opacity = (layer.opacity ?? 1) * parentAlpha;
      if (opacity <= 0) continue;
      if (layer.children?.length) {
        draw(layer.children, opacity);
      } else if (layer.imageData) {
        const img = toRgba8(layer.imageData);
        const lx = Math.round(layer.left || 0);
        const ly = Math.round(layer.top || 0);
        const sx0 = Math.max(0, -lx);
        const sy0 = Math.max(0, -ly);
        const sx1 = Math.min(img.width, w - lx);
        const sy1 = Math.min(img.height, h - ly);
        if (sx1 <= sx0 || sy1 <= sy0) continue;
        const src = img.data;
        for (let sy = sy0; sy < sy1; sy++) {
          const dy = sy + ly;
          let si = (sy * img.width + sx0) * 4;
          let di = (dy * w + (sx0 + lx)) * 4;
          for (let sx = sx0; sx < sx1; sx++, si += 4, di += 4) {
            const sa = (src[si + 3] / 255) * opacity;
            if (sa <= 0) continue;
            if (sa >= 0.999) {
              out[di] = src[si];
              out[di + 1] = src[si + 1];
              out[di + 2] = src[si + 2];
              out[di + 3] = 255;
            } else {
              const da = out[di + 3] / 255;
              const outA = sa + da * (1 - sa);
              if (outA > 0) {
                const inv = 1 / outA;
                const dFactor = da * (1 - sa);
                out[di] = Math.round((src[si] * sa + out[di] * dFactor) * inv);
                out[di + 1] = Math.round((src[si + 1] * sa + out[di + 1] * dFactor) * inv);
                out[di + 2] = Math.round((src[si + 2] * sa + out[di + 2] * dFactor) * inv);
                out[di + 3] = Math.round(outA * 255);
              }
            }
          }
        }
        drew = true;
      }
    }
  };
  draw(psd.children, 1);
  return drew ? { width: w, height: h, data: out } : null;
}

// ---------- PSD 段落扫描（零全量读取，跳过图层段） ----------
async function readExact(fh, length, position) {
  const buf = Buffer.allocUnsafe(length);
  let got = 0;
  while (got < length) {
    const { bytesRead } = await fh.read(buf, got, length - got, position + got);
    if (!bytesRead) break;
    got += bytesRead;
  }
  return got === length ? buf : buf.subarray(0, got);
}

/** 从 Image Resources 段里按 8BIM 块查找内嵌 JPEG 缩略图（ID 1036 / 1033）及索引色透明色标（ID 1047） */
function parseResourcesMeta(buf) {
  let off = 0;
  let jpeg = null;
  let transparencyIndex = -1;
  while (off + 12 <= buf.length) {
    if (buf.toString('ascii', off, off + 4) !== '8BIM') break;
    const id = buf.readUInt16BE(off + 4);
    const nameLen = buf[off + 6];
    const nameTotal = 1 + nameLen + ((1 + nameLen) % 2); // Pascal string padded to even length
    const sizeOff = off + 6 + nameTotal;
    if (sizeOff + 4 > buf.length) break;
    const dataSize = buf.readUInt32BE(sizeOff);
    const dataStart = sizeOff + 4;
    if (dataStart + dataSize > buf.length) break;
    if ((id === 1036 || id === 1033) && dataSize > 28) {
      const format = buf.readUInt32BE(dataStart);
      if (format === 1 && (!jpeg || id === 1036)) {
        // format === 1：28 字节头后面直接就是标准 JPEG 字节流
        jpeg = Buffer.from(buf.subarray(dataStart + 28, dataStart + dataSize));
      }
    } else if (id === 1047 && dataSize >= 2) {
      transparencyIndex = buf.readInt16BE(dataStart);
    }
    off = dataStart + dataSize + (dataSize % 2);
  }
  return { jpeg, transparencyIndex };
}

export async function parsePsdLayout(fh, fileSize) {
  if (fileSize < 38) throw new Error('无效的 PSD 文件');
  const head = await readExact(fh, 26, 0);
  if (head.length < 26 || head.toString('ascii', 0, 4) !== '8BPS') throw new Error('不是有效的 PSD 文件');
  const version = head.readUInt16BE(4);
  if (version !== 1 && version !== 2) throw new Error(`不支持的 PSD 版本（${version}）`);
  const large = version === 2;
  const channels = head.readUInt16BE(12);
  const height = head.readUInt32BE(14);
  const width = head.readUInt32BE(18);
  const depth = head.readUInt16BE(22);
  const colorMode = head.readUInt16BE(24);
  if (!width || !height) throw new Error('PSD 尺寸无效');

  let pos = 26;
  const cmLenBuf = await readExact(fh, 4, pos);
  if (cmLenBuf.length < 4) throw new Error('PSD 文件已截断');
  const colorModeLen = cmLenBuf.readUInt32BE(0);
  pos += 4;
  let palette;
  if (colorMode === 2 && colorModeLen === 768 && pos + 768 <= fileSize) {
    const palBuf = await readExact(fh, 768, pos);
    if (palBuf.length === 768) {
      palette = [];
      for (let i = 0; i < 256; i++) palette.push({ r: palBuf[i], g: palBuf[256 + i], b: palBuf[512 + i] });
    }
  }
  pos += colorModeLen;

  const resLenBuf = await readExact(fh, 4, pos);
  if (resLenBuf.length < 4) throw new Error('PSD 文件已截断');
  const resLen = resLenBuf.readUInt32BE(0);
  const resOffset = pos + 4;
  pos = resOffset + resLen;

  const lenBytes = large ? 8 : 4;
  const layerLenBuf = await readExact(fh, lenBytes, pos);
  if (layerLenBuf.length < lenBytes) throw new Error('PSD 文件已截断');
  const layerSectionLen = large ? Number(layerLenBuf.readBigUInt64BE(0)) : layerLenBuf.readUInt32BE(0);
  const layerDataStart = pos + lenBytes;

  // 仅窥探图层段开头的 layerCount 符号，判断合成图是否携带透明通道（不读取任何图层像素）
  let globalAlpha = false;
  if (layerSectionLen >= lenBytes + 2 && layerDataStart + lenBytes + 2 <= fileSize) {
    const peek = await readExact(fh, lenBytes + 2, layerDataStart);
    if (peek.length === lenBytes + 2) {
      const layerInfoLen = large ? Number(peek.readBigUInt64BE(0)) : peek.readUInt32BE(0);
      if (layerInfoLen >= 2 && peek.readInt16BE(lenBytes) < 0) globalAlpha = true;
    }
  }

  const compositeOffset = layerDataStart + layerSectionLen;
  return { version, large, channels, width, height, depth, colorMode, palette, resOffset, resLen, layerSectionLen, compositeOffset, fileSize };
}

export async function renderPsdPreviewFromFile(file, { maxDim = DEFAULT_MAX_DIM, maxPixels = DEFAULT_MAX_PIXELS } = {}) {
  const st = await fs.stat(file);
  const fh = await fs.open(file, 'r');
  let layout;
  let firstError = null;
  let resourcesMeta = null;

  const getResourcesMeta = async () => {
    if (resourcesMeta) return resourcesMeta;
    if (layout.resLen > 0 && layout.resLen <= MAX_RESOURCES_READ_BYTES && layout.resOffset + layout.resLen <= st.size) {
      const buf = await readExact(fh, layout.resLen, layout.resOffset);
      resourcesMeta = parseResourcesMeta(buf);
    } else {
      resourcesMeta = { jpeg: null, transparencyIndex: -1 };
    }
    return resourcesMeta;
  };

  try {
    layout = await parsePsdLayout(fh, st.size);

    // 路径 1（最快）：直接 seek 到合成图段读取，跳过全部图层数据
    const compositeLen = st.size - layout.compositeOffset;
    if (compositeLen >= 2 && compositeLen <= MEMORY_LIMIT) {
      try {
        const rawCompositeData = await readExact(fh, compositeLen, layout.compositeOffset);
        const imageResources = layout.colorMode === 2 ? { transparencyIndex: (await getResourcesMeta()).transparencyIndex } : undefined;
        const imageData = getCompositeImageData({
          width: layout.width,
          height: layout.height,
          channels: layout.channels,
          bitsPerChannel: layout.depth,
          colorMode: layout.colorMode,
          palette: layout.palette,
          imageResources,
          rawCompositeData,
          rawCompositeDataInfo: { large: layout.large, globalAlpha: layout.globalAlpha },
        });
        if (imageData?.data?.length) {
          const rgba = toRgba8(imageData);
          const scaled = downsampleRgba(rgba.data, rgba.width, rgba.height, maxDim, maxPixels);
          return {
            buffer: encodePng(scaled.data, scaled.width, scaled.height),
            contentType: 'image/png',
            width: layout.width,
            height: layout.height,
            previewWidth: scaled.width,
            previewHeight: scaled.height,
            strategy: 'composite',
          };
        }
      } catch (e) {
        firstError = e;
      }
    }

    // 路径 2：PSD 保存时关掉了“最大兼容性”（没有合成图）→ 尝试读取并合成可见图层
    if (st.size <= MAX_LAYER_FALLBACK_BYTES) {
      try {
        const full = await readExact(fh, st.size, 0);
        const psd = readPsd(full, {
          useImageData: true,
          skipCompositeImageData: true,
          skipThumbnail: true,
          skipLinkedFilesData: true,
          imageResourcesWhitelist: [],
          totalMemoryLimit: MEMORY_LIMIT,
        });
        const merged = compositeLayerImageData(psd);
        if (merged) {
          const scaled = downsampleRgba(merged.data, merged.width, merged.height, maxDim, maxPixels);
          return {
            buffer: encodePng(scaled.data, scaled.width, scaled.height),
            contentType: 'image/png',
            width: psd.width || layout.width,
            height: psd.height || layout.height,
            previewWidth: scaled.width,
            previewHeight: scaled.height,
            strategy: 'layers',
          };
        }
      } catch (e) {
        firstError ||= e;
      }
    }

    // 路径 3：兜底使用 PSD 内嵌 JPEG 缩略图
    try {
      const { jpeg } = await getResourcesMeta();
      if (jpeg?.length) {
        return {
          buffer: jpeg,
          contentType: 'image/jpeg',
          width: layout.width,
          height: layout.height,
          previewWidth: 0,
          previewHeight: 0,
          strategy: 'thumbnail',
        };
      }
    } catch (e) {
      firstError ||= e;
    }

    throw firstError || new Error('这个 PSD 文件没有可预览的图像数据');
  } finally {
    await fh.close().catch(() => {});
  }
}

// 作为 Worker Thread 运行时接收任务并返回渲染结果
if (!isMainThread && parentPort) {
  parentPort.on('message', async (msg) => {
    try {
      const res = await renderPsdPreviewFromFile(msg.file, { maxDim: msg.maxDim, maxPixels: msg.maxPixels });
      // 拷贝到独立的 ArrayBuffer 以支持零拷贝转移
      const ab = res.buffer.buffer.slice(res.buffer.byteOffset, res.buffer.byteOffset + res.buffer.byteLength);
      parentPort.postMessage(
        { id: msg.id, ok: true, result: { ...res, buffer: ab } },
        [ab],
      );
    } catch (e) {
      parentPort.postMessage({ id: msg.id, ok: false, error: e?.message || String(e) });
    }
  });
}
