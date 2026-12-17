const test = require('node:test'), assert = require('node:assert');
const { signedDistance, resample, encode } = require('../sdf-worker.js');

test('совпадает с полным перебором на случайных масках', () => {
  const n = 24;
  for (let t = 0; t < 40; t++) {
    const p = Math.random(), m = new Uint8Array(n * n).map(() => (Math.random() < p ? 255 : 0));
    m[0] = 255; m[1] = 0;
    const d = signedDistance(m, n);
    for (let i = 0; i < n * n; i++) {
      let best = Infinity;
      for (let j = 0; j < n * n; j++) if (m[j] !== m[i])
        best = Math.min(best, Math.hypot((i % n) - (j % n), ((i / n) | 0) - ((j / n) | 0)));
      assert.ok(Math.abs(d[i] - (m[i] ? best - 0.5 : 0.5 - best)) < 1e-4);
    }
  }
});

test('круг: расстояние, масштаб и кодирование', () => {
  const n = 1024, size = 256, R = 300, m = new Uint8Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++)
    if (Math.hypot(x + 0.5 - 512, y + 0.5 - 512) < R) m[y * n + x] = 255;
  const d = resample(signedDistance(m, n), n, size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const want = R / 4 - Math.hypot(x + 0.5 - 128, y + 0.5 - 128);
    assert.ok(Math.abs(d[y * size + x] - want) < 0.5, `${x},${y}`);
  }
  const b = encode(Float32Array.from([-16, -8, 0, 8, 16, 99]), 16);
  assert.deepStrictEqual([...b], [0, 64, 128, 191, 255, 255]);
});

test('пустая и залитая маска дают null', () => {
  assert.strictEqual(signedDistance(new Uint8Array(64), 8), null);
  assert.strictEqual(signedDistance(new Uint8Array(64).fill(255), 8), null);
});
