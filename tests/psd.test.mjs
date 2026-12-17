import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { initializeCanvas, writePsdBuffer } from 'ag-psd';
import { decodePsdCanvas } from '../web/src/psd.js';
import { getPsdPreview, readPsdDimensions } from '../server/psd-preview.js';
import { renderPsdPreviewFromFile } from '../server/psd-worker.js';

function createMockCanvas(width, height) {
  const canvas = {
    width,
    height,
    pixels: new Uint8ClampedArray(width * height * 4),
    draws: [],
    getContext() {
      return {
        globalAlpha: 1,
        save() {},
        restore() {},
        createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
        getImageData: (x, y, w, h) => ({ width: w, height: h, data: canvas.pixels.slice() }),
        putImageData: (img) => {
          canvas.pixels = new Uint8ClampedArray(img.data);
        },
        drawImage(src, dx, dy, dw = src.width, dh = src.height) {
          canvas.draws.push({ src, dx, dy, dw, dh, alpha: this.globalAlpha });
        },
      };
    },
  };
  return canvas;
}

initializeCanvas(createMockCanvas, (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }));

test('decodePsdCanvas decodes composite PSD image and scales oversized previews', async () => {
  const src = createMockCanvas(4, 2);
  src.pixels.set([255, 10, 20, 255], 0);
  const buf = writePsdBuffer({ width: 4, height: 2, canvas: src });

  const full = await decodePsdCanvas(buf, { createCanvas: createMockCanvas });
  assert.equal(full.width, 4);
  assert.equal(full.height, 2);
  assert.equal(full.canvas.width, 4);
  assert.deepEqual([...full.canvas.pixels.slice(0, 4)], [255, 10, 20, 255]);

  const scaled = await decodePsdCanvas(buf, { createCanvas: createMockCanvas, maxDim: 2 });
  assert.equal(scaled.width, 4, 'report original document width');
  assert.equal(scaled.height, 2, 'report original document height');
  assert.equal(scaled.canvas.width, 2);
  assert.equal(scaled.canvas.height, 1);
  assert.equal(scaled.canvas.draws.length, 1);
});

test('decodePsdCanvas falls back to compositing visible layers when composite image is absent', async () => {
  const layerCanvas = createMockCanvas(2, 2);
  layerCanvas.pixels.fill(200);
  const hiddenCanvas = createMockCanvas(2, 2);
  hiddenCanvas.pixels.fill(50);
  const fullBuf = writePsdBuffer({
    width: 6,
    height: 4,
    children: [
      { name: 'visible', left: 1, top: 2, opacity: 0.5, canvas: layerCanvas },
      { name: 'hidden', left: 0, top: 0, hidden: true, canvas: hiddenCanvas },
    ],
  });
  // Strip the trailing composite image data section (header 26B + 3 length-prefixed sections).
  let off = 26;
  for (let i = 0; i < 3; i++) off += 4 + fullBuf.readUInt32BE(off);
  const withoutComposite = fullBuf.subarray(0, off);

  const result = await decodePsdCanvas(withoutComposite, { createCanvas: createMockCanvas });
  assert.equal(result.width, 6);
  assert.equal(result.height, 4);
  assert.equal(result.canvas.draws.length, 1, 'only visible layer is drawn');
  assert.equal(result.canvas.draws[0].dx, 1);
  assert.equal(result.canvas.draws[0].dy, 2);
  assert.ok(Math.abs(result.canvas.draws[0].alpha - 0.5) < 0.02);
});

test('backend PSD preview skips huge layer sections via seek, downscales to PNG, and caches on disk', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'seed-psd-preview-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const src = createMockCanvas(20, 10);
  for (let i = 0; i < src.pixels.length; i += 4) {
    src.pixels[i] = 40;
    src.pixels[i + 1] = 120;
    src.pixels[i + 2] = 220;
    src.pixels[i + 3] = 255;
  }
  const baseBuf = writePsdBuffer({ width: 20, height: 10, canvas: src });

  // Inject a huge 8MB dummy Layer & Mask Info section before the composite image to prove
  // the backend seeks directly past layer data without loading layers into ag-psd.
  let off = 26;
  off += 4 + baseBuf.readUInt32BE(off); // Color Mode Data
  off += 4 + baseBuf.readUInt32BE(off); // Image Resources
  const origLayerLen = baseBuf.readUInt32BE(off);
  const compositeSection = baseBuf.subarray(off + 4 + origLayerLen);
  const fakeLayerLen = 8 * 1024 * 1024;
  const fakeLayerHeader = Buffer.alloc(4);
  fakeLayerHeader.writeUInt32BE(fakeLayerLen, 0);
  const bigPsd = Buffer.concat([
    baseBuf.subarray(0, off),
    fakeLayerHeader,
    Buffer.alloc(fakeLayerLen),
    compositeSection,
  ]);
  const file = path.join(dir, 'huge-layers.psd');
  await fs.writeFile(file, bigPsd);

  const dims = await readPsdDimensions(file);
  assert.deepEqual(dims, { width: 20, height: 10 });

  const rendered = await renderPsdPreviewFromFile(file, { maxDim: 10 });
  assert.equal(rendered.strategy, 'composite', 'must take fast seek composite path');
  assert.equal(rendered.contentType, 'image/png');
  assert.equal(rendered.width, 20);
  assert.equal(rendered.height, 10);
  assert.equal(rendered.previewWidth, 10);
  assert.equal(rendered.previewHeight, 5);
  assert.equal(rendered.buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.ok(rendered.buffer.length < 1024, 'preview PNG is tiny compared to 8MB PSD');

  // getPsdPreview renders in worker thread and hits cache on repeat calls
  const p1 = await getPsdPreview(file, { maxDim: 10 });
  assert.equal(p1.meta.width, 20);
  assert.equal(p1.meta.height, 10);
  const p2 = await getPsdPreview(file, { maxDim: 10 });
  assert.equal(p2.cacheFile, p1.cacheFile);
});

test('backend PSD preview falls back to compositing visible layers when composite section is missing', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'seed-psd-layers-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const layerCanvas = createMockCanvas(4, 4);
  layerCanvas.pixels.fill(210);
  const fullBuf = writePsdBuffer({
    width: 8,
    height: 6,
    children: [{ name: 'visible', left: 1, top: 1, opacity: 1, canvas: layerCanvas }],
  });
  let off = 26;
  for (let i = 0; i < 3; i++) off += 4 + fullBuf.readUInt32BE(off);
  const file = path.join(dir, 'no-composite.psd');
  await fs.writeFile(file, fullBuf.subarray(0, off));

  const rendered = await renderPsdPreviewFromFile(file);
  assert.equal(rendered.strategy, 'layers');
  assert.equal(rendered.contentType, 'image/png');
  assert.equal(rendered.width, 8);
  assert.equal(rendered.height, 6);
  assert.equal(rendered.buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
});
