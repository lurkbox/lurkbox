// Fuzzy text matching for Settings search: forgiving of typos, word order, missing spaces and accents.
// fuzzyScore(query, text) is 0 for no match, otherwise higher for a better one (an exact phrase beats loose words).

/** Lower case, accents dropped, anything but letters and digits turned into spaces. */
export function normalize(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Damerau-Levenshtein distance (adjacent swaps count as one edit), giving up past `max`. */
export function editDistance(a, b, max = 2) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const rows = [];
  for (let i = 0; i <= a.length; i++) rows.push([i]);
  for (let j = 1; j <= b.length; j++) rows[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    let best = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, rows[i - 2][j - 2] + 1);
      rows[i][j] = d;
      if (d < best) best = d;
    }
    if (best > max) return max + 1;
  }
  return rows[a.length][b.length];
}

const isSubsequence = (needle, hay) => {
  let i = 0;
  for (const ch of hay) { if (ch === needle[i]) i++; if (i === needle.length) return true; }
  return false;
};

/** How well one query word matches the text's words (0 = not at all). */
function tokenScore(tok, words, joined) {
  let best = 0;
  const typos = tok.length >= 7 ? 2 : tok.length >= 4 ? 1 : 0;
  for (const w of words) {
    if (w === tok) return 1;
    if (w.startsWith(tok)) best = Math.max(best, 0.9);
    else if (tok.length >= 3 && w.includes(tok)) best = Math.max(best, 0.7);
    else if (typos) {
      // A typo in the whole word, or in the part typed so far ("notifcat" for "notifications").
      const d = Math.min(editDistance(tok, w, typos), w.length > tok.length ? editDistance(tok, w.slice(0, tok.length), typos) : typos + 1);
      if (d <= typos) best = Math.max(best, d === 1 ? 0.6 : 0.5);
    }
    if (!best && tok.length >= 3 && tok[0] === w[0] && isSubsequence(tok, w)) best = 0.35; // "hwdec", "notif"
  }
  // Spaces left out or added ("fullscreen" for "Full screen").
  if (best < 0.7 && tok.length >= 4 && joined.includes(tok)) best = 0.7;
  return best;
}

/** 0 when the query doesn't match the text, otherwise a score; every query word has to match something. */
export function fuzzyScore(query, text) {
  const q = normalize(query);
  if (!q) return 0;
  const t = normalize(text);
  if (!t) return 0;
  const words = t.split(' ');
  const joined = words.join('');
  // Two neighbouring words as one too, so "fullscren" (a typo and no space) still finds "Full screen".
  for (let i = 0, n = Math.min(words.length, 40); i + 1 < n; i++) words.push(words[i] + words[i + 1]);
  let sum = 0;
  const toks = q.split(' ');
  for (const tok of toks) {
    const s = tokenScore(tok, words, joined);
    if (!s) return 0;
    sum += s;
  }
  let score = sum / toks.length;
  if (t.includes(q)) score += 0.5; // the phrase as typed
  if (t.startsWith(q)) score += 0.2;
  return score;
}
