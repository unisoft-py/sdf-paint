'use strict';
// Одномерное преобразование расстояний (Felzenszwalb, Huttenlocher)
function edt1d(f, d, v, z, n) {
  let q = 0;
  v[0] = 0; z[0] = -1e20; z[1] = 1e20;
  for (let i = 1; i < n; i++) {
    let p;
    do {
      const r = v[q];
      p = (f[i] + i * i - f[r] - r * r) / (2 * (i - r));
    } while (p <= z[q] && --q >= 0);
    q++;
    v[q] = i; z[q] = p; z[q + 1] = 1e20;
  }
  q = 0;
  for (let i = 0; i < n; i++) {
    while (z[q + 1] < i) q++;
    const r = v[q];
    d[i] = (i - r) * (i - r) + f[r];
  }
}

function edt2d(g, n) {
  const f = new Float64Array(n), d = new Float64Array(n);
  const v = new Int32Array(n), z = new Float64Array(n + 1);
  for (let x = 0; x < n; x++) {
    for (let y = 0; y < n; y++) f[y] = g[y * n + x];
    edt1d(f, d, v, z, n);
    for (let y = 0; y < n; y++) g[y * n + x] = d[y];
  }
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) f[x] = g[y * n + x];
    edt1d(f, d, v, z, n);
    for (let x = 0; x < n; x++) g[y * n + x] = d[x];
  }
}

// mask: Uint8Array n*n, 0 или 255. Результат: расстояние в пикселях маски,
// внутри плюс, снаружи минус. null, если края нет (пусто или залито целиком).
function signedDistance(mask, n) {
  const len = n * n, out = new Float64Array(len), inn = new Float64Array(len);
  let count = 0;
  for (let i = 0; i < len; i++) {
    const on = mask[i] > 127;
    if (on) count++;
    out[i] = on ? 0 : 1e12;
    inn[i] = on ? 1e12 : 0;
  }
  if (count === 0 || count === len) return null;
  edt2d(out, n);
  edt2d(inn, n);
  const dist = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    dist[i] = inn[i] > 0 ? Math.sqrt(inn[i]) - 0.5 : 0.5 - Math.sqrt(out[i]);
  }
  return dist;
}

// Уменьшает поле n -> size (n кратно size) и переводит расстояния в пиксели результата.
function resample(dist, n, size) {
  const k = n / size, res = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let s = 0;
    for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) s += dist[(y * k + j) * n + x * k + i];
    res[y * size + x] = s / (k * k) / k;
  }
  return res;
}

// spread: сколько пикселей результата от края до чистого чёрного или белого.
function encode(dist, spread) {
  const b = new Uint8ClampedArray(dist.length);
  for (let i = 0; i < b.length; i++) b[i] = Math.round((0.5 + dist[i] / (2 * spread)) * 255);
  return b;
}

if (typeof module !== 'undefined') {
  module.exports = { signedDistance, resample, encode };
} else {
  self.onmessage = (e) => {
    const { id, mask, n, size, spread } = e.data;
    const full = signedDistance(mask, n);
    if (!full) { self.postMessage({ id, empty: true }); return; }
    const dist = resample(full, n, size);
    const bytes = encode(dist, spread);
    self.postMessage({ id, size, dist, bytes }, [dist.buffer, bytes.buffer]);
  };
}
