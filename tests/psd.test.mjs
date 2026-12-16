import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeCanvas, writePsdBuffer } from 'ag-psd';
import { decodePsdCanvas } from '../web/src/psd.js';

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
