// Fetches PCSO 6/42–6/58 results and saves them to results.json for the Lotto Bet Tracker.
// Source 1: PCSO results page. Backups for anything missing: LottoPCSO, Inquirer, GMA News.
// Also saves each draw's jackpot winners count, and the posted jackpot for upcoming draws (from LottoPCSO).
// Usage: node scripts/fetch-results.mjs   (env DAYS = how many days back to check, default 3)
import { readFile, writeFile } from 'node:fs/promises';

const OUT = 'results.json';
const DAYS = Math.max(1, Math.min(120, parseInt(process.env.DAYS || '3', 10) || 3));
const GAMES = { '6/42': { max: 42, days: [2, 4, 6] }, '6/45': { max: 45, days: [1, 3, 5] }, '6/49': { max: 49, days: [2, 4, 0] }, '6/55': { max: 55, days: [1, 3, 6] }, '6/58': { max: 58, days: [2, 5, 0] } };
const MONTHS = ['january','february','march','april','may','june','july','august','september','october','november','december'];
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', 'Accept-Language': 'en-US,en;q=0.9' };

const pad = n => String(n).padStart(2, '0');
// Today's date in the Philippines (UTC+8), as YYYY-MM-DD
const phToday = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dow = s => new Date(s + 'T00:00:00Z').getUTCDay();

// HTML -> lines of plain text (each table row / block becomes its own line)
function textLines(html) {
  return html
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(tr|p|div|li|h\d|table|section|article)>|<br\s*\/?>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' | ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#8369;|&#x20b1;/gi, 'P').replace(/&#\d+;|&\w+;/g, ' ')
    .split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

const GAME_RE = /\b6\s*\/\s*(42|45|49|55|58)\b/;
const OTHER_GAME_RE = /\b[2-6]\s*d\b|swertres|ez2|digit|\bstl\b|pares/i; // 6D, 4D, 3D, 2D games
// 6 numbers joined by dashes (05-12-18-...) or by spaces as two-digit numbers (05 12 18 ...)
const COMBO_RE = /(?<![\d,.])(?:(\d{1,2})\s*-\s*(\d{1,2})\s*-\s*(\d{1,2})\s*-\s*(\d{1,2})\s*-\s*(\d{1,2})\s*-\s*(\d{1,2})|(\d\d) (\d\d) (\d\d) (\d\d) (\d\d) (\d\d))(?![\d,.])/;
const MDY_RE = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/;
const LONG_RE = /\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2}),?\s+(\d{4})\b/i;
const comboNums = m => (m[1] ? m.slice(1, 7) : m.slice(7, 13));
const MONEY_RE = /(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d{4,}(?:\.\d+)?)/;

function validNums(g, a) {
  const n = a.map(Number);
  if (n.length !== 6 || n.some(x => !Number.isInteger(x) || x < 1 || x > GAMES[g].max) || new Set(n).size !== 6) return null;
  return n.sort((x, y) => x - y);
}

// Pull results out of page text. A line with 6 numbers is a result; its game is on the same line or the
// nearest game label above it (stopping at 6D/3D/2D labels). Date: M/D/YYYY on the line, else a
// "December 14, 2026" date next to the game label, else the page's own date.
export function parseResults(lines, pageDate = null, src = '') {
  const out = [];
  lines.forEach((line, i) => {
    const m = line.match(COMBO_RE);
    if (!m) return;
    let gm = line.match(GAME_RE), gameLine = gm ? line : null;
    if (!gameLine && !OTHER_GAME_RE.test(line)) for (let k = i - 1; k >= Math.max(0, i - 4); k--) {
      if (COMBO_RE.test(lines[k])) break;
      if (GAME_RE.test(lines[k])) { gameLine = lines[k]; gm = lines[k].match(GAME_RE); break; }
      if (OTHER_GAME_RE.test(lines[k])) break;
    }
    if (!gm) return; // belongs to 6D/4D/3D/2D or no label
    const g = '6/' + gm[1], n = validNums(g, comboNums(m));
    if (!n) return;
    let d = pageDate;
    const lm = gameLine.match(LONG_RE) || line.match(LONG_RE);
    if (lm) d = `${lm[3]}-${pad(MONTHS.indexOf(lm[1].toLowerCase()) + 1)}-${pad(lm[2])}`;
    const dm = line.match(MDY_RE); // PCSO writes Month/Day/Year
    if (dm) d = `${dm[3]}-${pad(dm[1])}-${pad(dm[2])}`;
    if (!d) return;
    const after = line.slice(line.indexOf(m[0]) + m[0].length).replace(MDY_RE, ' ');
    const am = after.match(MONEY_RE);
    const nm = !am && lines[i + 1] && !COMBO_RE.test(lines[i + 1]) ? lines[i + 1].match(MONEY_RE) : null;
    const jm = am || nm;
    // Jackpot winners: the number in the cell right after the jackpot (PCSO, Inquirer) — on the same
    // line, or on its own line when the table is built from separate blocks — or a "Jackpot Winner(s)"
    // row just below (LottoPCSO). "*" or missing = not reported.
    let w = null;
    const cellAfter = t => { const wm = t.match(/^\s*\|?\s*(\d{1,3})\s*(?:\||$)/); return wm ? +wm[1] : null; };
    if (am) w = cellAfter(after.slice(after.indexOf(am[0]) + am[0].length));
    if (w === null && jm) {
      const jl = am ? i : i + 1, jt = lines[jl];
      if (!am) w = cellAfter(jt.slice(jt.indexOf(jm[0]) + jm[0].length));
      const nx = lines[jl + 1];
      if (w === null && nx && /^\|?\s*\d{1,3}\s*\|?$/.test(nx)) w = +nx.replace(/\D/g, '');
    }
    if (w === null) for (let k = i + 1; k <= Math.min(lines.length - 1, i + 3); k++) {
      if (COMBO_RE.test(lines[k]) || GAME_RE.test(lines[k])) break;
      if (/winner/i.test(lines[k])) { const wm = lines[k].replace(/\(\s*6\s*out\s*of\s*6\s*\)/i, '').match(/(\d{1,3})\s*\|?\s*$/); if (wm) w = +wm[1]; break; }
    }
    out.push({ g, d, n, j: jm ? Math.round(parseFloat(jm[1].replace(/,/g, ''))) : 0, w, src });
  });
  return out;
}

// Upcoming draws: LottoPCSO shows "Stand by…" with the posted jackpot, e.g. "Jackpot Prize | P500 Million"
const amountOf = s => {
  const m = s.match(/(\d[\d,]*(?:\.\d+)?)\s*(billion|million)?/i);
  if (!m) return 0;
  const v = parseFloat(m[1].replace(/,/g, ''));
  return Math.round(v * (/billion/i.test(m[2] || '') ? 1e9 : /million/i.test(m[2] || '') ? 1e6 : 1));
};
export function parseUpcoming(lines, src = '') {
  const out = [];
  lines.forEach((line, i) => {
    if (!/stand\s*by/i.test(line)) return;
    let gl = null;
    for (let k = i; k >= Math.max(0, i - 3); k--) { if (GAME_RE.test(lines[k])) { gl = lines[k]; break; } if (k < i && COMBO_RE.test(lines[k])) break; }
    if (!gl) return;
    const lm = gl.match(LONG_RE);
    if (!lm) return;
    const g = '6/' + gl.match(GAME_RE)[1], d = `${lm[3]}-${pad(MONTHS.indexOf(lm[1].toLowerCase()) + 1)}-${pad(lm[2])}`;
    let j = 0;
    for (let k = i + 1; k <= Math.min(lines.length - 1, i + 3); k++) {
      if (GAME_RE.test(lines[k])) break;
      if (/jackpot/i.test(lines[k]) && !/winner/i.test(lines[k])) { j = amountOf(lines[k].replace(/jackpot[^|]*\|/i, '')); break; }
    }
    if (j >= 1e6) out.push({ g, d, j, src });
  });
  return out;
}

async function get(url) {
  const r = await fetch(url, { headers: UA, redirect: 'follow', signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}

async function fromPcso() {
  const html = await get('https://www.pcso.gov.ph/SearchLottoResult.aspx');
  return parseResults(textLines(html), null, 'pcso');
}

async function fromInquirer(date) {
  const [y, m, d] = date.split('-').map(Number);
  const html = await get(`https://www.inquirer.net/lotto-results/${MONTHS[m - 1]}-${d}-${y}/`);
  let lines = textLines(html);
  // Only the day's own table: stop before the "Recent Lotto Results" list of older draws
  const stop = lines.findIndex(l => /recent lotto results/i.test(l));
  if (stop > 0) lines = lines.slice(0, stop);
  return parseResults(lines, date, 'inquirer');
}

// LottoPCSO: each result table is headed "6/58 Ultra Lotto | December 13, 2026"
let homeUpcoming = [];
async function fromLottoPcso(date = null) {
  let url = 'https://www.lottopcso.com/';
  if (date) { const [y, m, d] = date.split('-').map(Number); url += `pcso-lotto-result-${MONTHS[m - 1]}-${d}-${y}/`; }
  const lines = textLines(await get(url));
  if (!date) homeUpcoming = parseUpcoming(lines, 'lottopcso');
  return parseResults(lines, null, 'lottopcso');
}

// GMA News: one page per day, numbers written "29 18 37 15 17 12"
async function fromGma(date) {
  const [y, m, d] = date.split('-').map(Number);
  return parseResults(textLines(await get(`https://www.gmanetwork.com/news/lotto/results-${MONTHS[m - 1]}-${pad(d)}-${y}/`)), date, 'gma');
}

async function main() {
  const today = phToday(), from = addDays(today, -(DAYS - 1));
  let file = { updated: null, results: [] };
  try { file = JSON.parse(await readFile(OUT, 'utf8')); } catch { console.log('No results.json yet, creating it.'); }
  const map = new Map((file.results || []).map(r => [r.g + '|' + r.d, r]));
  const inWindow = r => r.d >= from && r.d <= today;
  const found = new Map();
  const take = (list, name) => {
    let c = 0;
    list.filter(inWindow).forEach(r => {
      const k = r.g + '|' + r.d, ex = found.get(k);
      if (!ex) { found.set(k, r); c++; }
      else if ((ex.w === null || ex.w === undefined) && r.w !== null && r.w !== undefined && ex.n.join() === r.n.join()) ex.w = r.w; // winners from a later source
    });
    console.log(`${name}: ${c} result(s) in ${from}..${today}`);
  };
  let ok = 0;

  try { take(await fromPcso(), 'PCSO'); ok++; } catch (e) { console.log('PCSO failed:', e.message); }
  try { take(await fromLottoPcso(), 'LottoPCSO latest'); ok++; } catch (e) { console.log('LottoPCSO latest failed:', e.message); }

  // Backups, in order, for any scheduled draw in the window still missing (or missing its winners count)
  const backups = [['Inquirer', fromInquirer], ['GMA', fromGma], ['LottoPCSO', fromLottoPcso]];
  const known = (g, d) => { const f = found.get(g + '|' + d), m = map.get(g + '|' + d); return f && ((f.w !== null && f.w !== undefined) || (m && m.w !== undefined && m.n.join() === f.n.join())); };
  for (let d = from; d <= today; d = addDays(d, 1)) {
    for (const [name, fn] of backups) {
      const missing = Object.keys(GAMES).filter(g => GAMES[g].days.includes(dow(d)) && !known(g, d));
      if (!missing.length) break;
      try { take(await fn(d), `${name} ${d}`); ok++; } catch (e) { console.log(`${name} ${d} failed:`, e.message); }
      await new Promise(r => setTimeout(r, 800));
    }
  }

  let added = 0, changed = 0;
  for (const [k, r] of found) {
    const ex = map.get(k), rec = { g: r.g, d: r.d, n: r.n, j: r.j, src: r.src };
    if (r.w !== null && r.w !== undefined) rec.w = r.w;
    if (!ex) { map.set(k, rec); added++; console.log(`+ ${r.g} ${r.d} ${r.n.map(pad).join('-')} (${r.src})${rec.w !== undefined ? ' winners ' + rec.w : ''}`); }
    else if (ex.n.join() !== r.n.join() && (r.src === 'pcso' || ex.src !== 'pcso')) { map.set(k, rec); changed++; console.log(`~ ${r.g} ${r.d} ${ex.n.join('-')} -> ${r.n.join('-')} (${r.src})`); }
    else {
      if (!ex.j && r.j) { ex.j = r.j; changed++; }
      if (ex.w === undefined && rec.w !== undefined) { ex.w = rec.w; changed++; console.log(`w ${r.g} ${r.d} winners ${rec.w}`); }
    }
  }

  // Posted jackpots for upcoming draws (dropped once the draw date has passed or its result is in)
  const upcoming = {};
  let upChanged = false;
  for (const [g, u] of Object.entries(file.upcoming || {})) if (u.d >= today && !map.has(g + '|' + u.d)) upcoming[g] = u; else upChanged = true;
  for (const u of homeUpcoming) {
    if (u.d < today || map.has(u.g + '|' + u.d)) continue;
    const cur = upcoming[u.g];
    if (!cur || cur.d !== u.d || cur.j !== u.j) { upcoming[u.g] = { d: u.d, j: u.j, src: u.src }; upChanged = true; console.log(`jackpot ${u.g} ${u.d} P${u.j.toLocaleString()} (${u.src})`); }
  }
  // Still missing after both sources (may be posted later, or no draw that night)
  for (let d = from; d <= today; d = addDays(d, 1))
    Object.keys(GAMES).filter(g => GAMES[g].days.includes(dow(d)) && !map.has(g + '|' + d)).forEach(g => console.log(`? ${g} ${d} not found yet`));

  if (!ok) { console.error('Both sources failed. Nothing updated.'); process.exit(1); }
  if (added || changed || upChanged) {
    const results = [...map.values()].sort((a, b) => a.d.localeCompare(b.d) || a.g.localeCompare(b.g));
    await writeFile(OUT, JSON.stringify({ updated: new Date().toISOString(), upcoming, results }, null, 1) + '\n');
  }
  console.log(`Done: ${added} added, ${changed} updated, ${map.size} total, ${Object.keys(upcoming).length} upcoming jackpot(s).`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e); process.exit(1); });
