// Writes text as separate, slightly shaky pen strokes, for testing handwriting search.
const A = { // y: -9 top of tall letters, 0 top of small letters, 10 baseline, 18 bottom of tails
  a: ['7,2 4,0 1,2 0,6 2,10 5,9 7,5 7,1 7,8 9,10'], b: ['0,-9 0,10 0,4 3,0 6,2 7,6 5,10 1,9'], c: ['7,2 4,0 1,2 0,6 2,10 5,10 7,8'], d: ['7,2 4,0 1,2 0,6 2,10 5,9 7,5 7,-9 7,10'], e: ['0,5 7,5 6,1 3,0 0,3 0,7 3,10 7,8'],
  f: ['7,-7 5,-9 3,-7 3,10', '0,0 6,0'], g: ['7,2 4,0 1,2 0,6 2,10 5,9 7,5 7,1 7,14 4,18 1,16'], h: ['0,-9 0,10 0,4 3,0 6,1 7,4 7,10'], i: ['1,0 1,10', '1,-5 1.4,-4.6'], k: ['0,-9 0,10', '6,0 0,6 6,10'], l: ['1,-9 1,8 3,10'],
  m: ['0,0 0,10 0,3 3,0 5,2 5,10 5,3 8,0 10,2 10,10'], n: ['0,0 0,10 0,4 3,0 6,1 7,4 7,10'], o: ['4,0 1,2 0,6 2,10 5,10 7,6 6,2 4,0'], p: ['0,0 0,18 0,3 3,0 6,2 7,6 5,10 1,9'], r: ['0,0 0,10 0,4 3,0 6,1'], s: ['7,1 4,0 1,2 3,5 6,7 5,10 0,9'],
  t: ['3,-6 3,8 5,10 7,9', '0,0 6,0'], u: ['0,0 0,7 2,10 5,9 7,5 7,0 7,10'], v: ['0,0 3,10 7,0'], w: ['0,0 2,10 5,2 8,10 10,0'], x: ['0,0 7,10', '7,0 0,10'], y: ['0,0 3,9', '7,0 2,18'], z: ['0,0 7,0 0,10 7,10'],
};
let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647 - 0.5;
export function write(text, x, y, { scale = 1.3, slope = 0, z = Date.now() } = {}) {
  const out = []; let cx = 0;
  for (const ch of text) {
    if (ch === ' ') { cx += 9; continue; }
    let w = 0;
    for (const st of A[ch]) {
      const pts = st.split(' ').map(p => p.split(',').map(Number)), p = [];
      pts.forEach(([a, b], i) => {
        w = Math.max(w, a); const [pa, pb] = pts[i - 1] || [a, b], n = i ? 4 : 1;
        for (let k = 1; k <= n; k++) { const u = cx + pa + (a - pa) * k / n + rnd() * 0.5, v = pb + (b - pb) * k / n + rnd() * 0.5; p.push(+(x + (u - v * 0.12) * scale).toFixed(2), +(y + v * scale + u * scale * slope).toFixed(2), 1); }
      });
      out.push({ id: 'w' + z + '-' + out.length, t: 's', tool: 'pen', c: '#1b1b1f', w: 1.8, l: 'base', z: z + out.length, u: z, p });
    }
    cx += w + 3 + rnd();
  }
  return out;
}
