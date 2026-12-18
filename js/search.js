// Text matching. Handwriting is matched loosely, because recognition makes small mistakes.
const norm = s => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
const words = s => norm(s).match(/[\p{L}\p{N}]+/gu) || [];

/** Edit distance, giving up once it passes `max`. */
export function distance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i]; let low = i;
    for (let j = 1; j <= b.length; j++) { next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); low = Math.min(low, next[j]); }
    if (low > max) return max + 1; row = next;
  }
  return row[b.length];
}
function wordMatch(q, w) {
  if (w.includes(q)) return true;
  const slack = q.length < 4 ? 0 : q.length < 8 ? 1 : 2;
  if (!slack) return false;
  return distance(q, w, slack) <= slack || (q.length > 4 && w.length > q.length && distance(q, w.slice(0, q.length), slack) <= slack);
}
/** Handwritten lines that match. Every query word must appear on a line or the one after it. */
export function matchLines(lines, query) {
  const q = words(query); if (!q.length) return [];
  const ws = lines.map(l => words(l.t)), squash = q.join(''), out = [];
  lines.forEach((l, i) => {
    const here = q.some(x => ws[i].some(w => wordMatch(x, w)));
    const both = [...ws[i], ...(ws[i + 1] || [])];
    // The squashed check covers words that recognition split or joined.
    if ((here && q.every(x => both.some(w => wordMatch(x, w)))) || (squash.length > 4 && ws[i].join('').includes(squash))) out.push(l);
  });
  return out;
}
