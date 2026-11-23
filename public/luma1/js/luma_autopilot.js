// luma_autopilot.js — Autopilot for the Pattern Editor: generates semi-random patterns in a style.
// Uses luma_sequencer.js's grid (seqSteps, seqShifts, seqRatchet, seqRowShuffle, seqNS).
//
// Each style is a template. Per instrument, `v` lists variants (one is picked per pattern) of
// the hits that define the style; `x` adds optional hits, each with its own chance. Strings
// repeat over the pattern (16 chars = one bar, 32 = two bars).
//   v:  X loud · x soft · O open (hi-hat) · . off
//   x:  1–9 soft hit at 10–90% · A–I loud hit at 10–90% · a–i open hi-hat at 10–90%
// Binary instruments (claps, toms, congas, cowbell, rimshot) play any hit as on.
// whole: the row's hits are one figure (a clave): Generate, More and Less treat them as one.
// ratchet: chance weight and repeat counts per instrument (the Ratchet slider at 50% = weight).
// lay: ticks an instrument sits behind (+) or ahead of (−) the beat, at Nudge 100%.
// human: how far the Nudge slider spreads hits at 100% (1 = ±5 ticks).
// fill: chance of a fill over the pattern's last 4 steps, and the instruments that play it.
// shuffle: what Auto Shuffle picks: AUTO CORR (16 or 8) and the LM-1 percentages to pick from.

const AP_V = {BAS:0,SNR:1,HH:2,CLP:3,CBS:4,TMB:5,THI:6,TLO:7,CHI:8,CLO:9,CWB:10,RS:11};
const AP_SHUFFLE_PCT = [50,54,58,62,66,70]; // the LM-1's ADJ SHFL settings

const AP_STYLES = [
  { name:'Rock', bpm:[110,130], shuffle:{res:16,pct:[50]},
    rows:{ BAS:{v:['X.......X.......','X.......X.X.....','X......XX.......','X.X.....X.......'], x:'......1...2...1.'},
           SNR:{v:['....X.......X...'], x:'.......1.......2'},
           HH: {v:['X.x.X.x.X.x.X.x.','X.X.X.X.X.X.X.X.'], x:'..............c.'} },
    ratchet:{SNR:{w:.3,k:[2]}, HH:{w:.15,k:[2]}}, fill:{p:.35, voices:[['SNR'],['THI','TLO'],['SNR','THI','TLO']]} },

  { name:'Disco', bpm:[115,125], shuffle:{res:16,pct:[50,54]},
    rows:{ BAS:{v:['X...X...X...X...']},
           SNR:{v:['....X.......X...']},
           CLP:{v:['....X.......X...','................']},
           HH: {v:['x.O.x.O.x.O.x.O.','xxOxxxOxxxOxxxOx']},
           TMB:{v:['....X.......X...','x.x.x.x.x.x.x.x.'], x:'..2...2...2...2.'},
           CBS:{v:['................','xXxxxXxxxXxxxXxx']} },
    ratchet:{SNR:{w:.2,k:[2]}, HH:{w:.2,k:[2]}}, fill:{p:.3, voices:[['SNR'],['THI','TLO']]} },

  { name:'Funk', bpm:[95,110], shuffle:{res:16,pct:[50,54,58]}, lay:{SNR:1},
    rows:{ BAS:{v:['X.........X..X..','X..X......X.....','X.X....X..X.....','X......X.X....X.'], x:'...1..1....1..1.'},
           SNR:{v:['....X.......X...'], x:'.2.2..2.31.2.2.2'},
           HH: {v:['XxXxXxXxXxXxXxXx','XxxxXxxxXxxxXxxx'], x:'.......b.......b'},
           TMB:{v:['................'], x:'....3.......3...'},
           CWB:{v:['................'], x:'..1.....1.....1.'} },
    ratchet:{SNR:{w:.25,k:[2,3]}, HH:{w:.2,k:[2]}}, fill:{p:.3, voices:[['SNR'],['THI','TLO']]} },

  { name:'Hip-Hop', bpm:[85,95], shuffle:{res:16,pct:[58,62]}, lay:{SNR:1, CLP:1},
    rows:{ BAS:{v:['X.........X.....','X......X..X.....','X.X.......X..X..','X..X..X...X.....'], x:'.......1.2....1.'},
           SNR:{v:['....X.......X...'], x:'.......1.......1'},
           CLP:{v:['....X.......X...','................']},
           HH: {v:['x.x.x.x.x.x.x.x.','XxXxXxXxXxXxXxXx'], x:'.............b..'} },
    ratchet:{HH:{w:.3,k:[2,3]}, SNR:{w:.1,k:[2]}}, fill:{p:.2, voices:[['SNR']]} },

  { name:'Electro', bpm:[110,130], shuffle:{res:16,pct:[50]}, human:.4,
    rows:{ BAS:{v:['X.....X.......X.','X.....X...X..X..','X..X..X...X.....'], x:'.........1....1.'},
           CLP:{v:['....X.......X...']},
           SNR:{v:['....X.......X...','................']},
           HH: {v:['xxxxXxxxxxxxXxxx','x.x.x.x.x.x.x.x.']},
           CWB:{v:['..X..X....X..X..','X..X..X...X.X...','................']},
           THI:{v:['................'], x:'..........1..1..'} },
    ratchet:{HH:{w:.3,k:[2,3,4]}, CLP:{w:.2,k:[2]}}, fill:{p:.3, voices:[['THI','TLO'],['CLP']]} },

  { name:'Synth-Pop / New Wave', bpm:[120,140], shuffle:{res:16,pct:[50]}, human:.6,
    rows:{ BAS:{v:['X...X...X...X...','X.......X.......','X..X....X.X.....']},
           SNR:{v:['....X.......X...']},
           CLP:{v:['....X.......X...','................']},
           HH: {v:['X.X.X.X.X.X.X.X.','XxXxXxXxXxXxXxXx']},
           TMB:{v:['x.x.x.x.x.x.x.x.','....X.......X...','................']} },
    ratchet:{SNR:{w:.2,k:[2]}, HH:{w:.15,k:[2]}}, fill:{p:.3, voices:[['SNR'],['THI','TLO']]} },

  { name:'Darkwave', bpm:[110,130], shuffle:{res:16,pct:[50]}, human:.2,
    rows:{ BAS:{v:['X...X...X...X...','X.......X.X.....','X..X....X..X....']},
           SNR:{v:['....X.......X...']},
           CLP:{v:['....X.......X...','................']},
           HH: {v:['x.x.x.x.x.x.x.x.','xxxxxxxxxxxxxxxx','X.x.X.x.X.x.X.x.'], x:'..............c.'},
           TLO:{v:['................','X..X..X.........'], x:'..........2..1..'} },
    ratchet:{SNR:{w:.15,k:[2]}, HH:{w:.2,k:[2,3]}}, fill:{p:.3, voices:[['THI','TLO'],['SNR']]} },

  { name:'Slow Jam', bpm:[65,80], shuffle:{res:16,pct:[54,58]}, lay:{RS:1, SNR:1, CLP:2},
    rows:{ BAS:{v:['X.........X.....','X......X.X......','X.....X...X..X..'], x:'..............1.'},
           RS: {v:['....X.......X...']},
           SNR:{v:['................','....x.......x...']},
           CLP:{v:['....X.......X...','................']},
           CBS:{v:['xxxxxxxxxxxxxxxx','XxxxXxxxXxxxXxxx']},
           HH: {v:['x.x.x.x.x.x.x.x.','................']},
           TLO:{v:['................'], x:'..............1.'} },
    ratchet:{HH:{w:.3,k:[2,3]}, CBS:{w:.1,k:[2]}}, fill:{p:.15, voices:[['THI','TLO']]} },

  { name:'Shuffle / Blues', bpm:[90,120], shuffle:{res:8,pct:[66,70]},
    rows:{ BAS:{v:['X.......X.......','X.....x.X.......','X.......X.....x.'], x:'..........3.....'},
           SNR:{v:['....X.......X...'], x:'..1...2...1...2.'},
           HH: {v:['X.x.X.x.X.x.X.x.'], x:'..............c.'},
           RS: {v:['................'], x:'....2.......2...'} },
    ratchet:{SNR:{w:.15,k:[3]}, HH:{w:.1,k:[3]}}, fill:{p:.3, voices:[['SNR'],['THI','TLO']]} },

  { name:'Reggae One Drop', bpm:[70,80], shuffle:{res:16,pct:[50,54,58]}, lay:{RS:1},
    rows:{ BAS:{v:['........X.......']},
           RS: {v:['........X.......'], x:'..1.......1...1.'},
           SNR:{v:['................'], x:'...........1....'},
           HH: {v:['x.x.x.x.x.x.x.x.','x.X.x.X.x.X.x.X.'], x:'..............c.'} },
    ratchet:{HH:{w:.25,k:[2,3]}, RS:{w:.2,k:[2]}}, fill:{p:.25, voices:[['THI','TLO'],['RS']]} },

  { name:'Sleng Teng', bpm:[100,115], shuffle:{res:16,pct:[50]}, human:.3,
    rows:{ BAS:{v:['X.....X.X.......','X..X....X..X....','X.....X.X.....X.']},
           SNR:{v:['....X.......X...']},
           RS: {v:['................'], x:'..1.......1...1.'},
           HH: {v:['x.x.x.x.x.x.x.x.','x.X.x.X.x.X.x.X.']},
           CWB:{v:['................'], x:'..........1.....'} },
    ratchet:{SNR:{w:.15,k:[2]}, HH:{w:.1,k:[2]}}, fill:{p:.2, voices:[['SNR'],['THI','TLO']]} },

  { name:'Bossa Nova', bpm:[120,140], shuffle:{res:16,pct:[50]}, human:.6,
    rows:{ BAS:{v:['X..xX..xX..xX..x']},
           RS: {v:['X..X..X...X..X..'+'..X..X...X..X...','X..X..X...X.X...'], whole:true},
           CBS:{v:['xXxxxXxxxXxxxXxx','x.X.x.X.x.X.x.X.']},
           HH: {v:['................','x.x.x.x.x.x.x.x.']} },
    ratchet:{CBS:{w:.1,k:[2]}}, fill:{p:.1, voices:[['RS']]} },

  { name:'Latin / Salsa', bpm:[90,110], shuffle:{res:16,pct:[50]},
    rows:{ CWB:{v:['X...X...X...X...','X.X.X.X.X.X.X.X.']},
           RS: {v:['X..X..X...X.X...'], whole:true},
           CHI:{v:['....X.......X...'], x:'......2.......2.'},
           CLO:{v:['......X.......XX','..............XX']},
           BAS:{v:['...X.......X....','X.........X.....','................']},
           CBS:{v:['XxXxXxXxXxXxXxXx','x.x.x.x.x.x.x.x.']} },
    ratchet:{CHI:{w:.15,k:[2]}, CWB:{w:.1,k:[2]}}, fill:{p:.35, voices:[['THI','TLO'],['CHI','CLO']]} },

  { name:'Motown', bpm:[100,120], shuffle:{res:16,pct:[50,54]},
    rows:{ BAS:{v:['X.......X.......','X..X....X.X.....','X...X...X...X...']},
           SNR:{v:['....X.......X...','X...X...X...X...']},
           TMB:{v:['X...X...X...X...','x.X.x.X.x.X.x.X.']},
           HH: {v:['x.x.x.x.x.x.x.x.']},
           CLP:{v:['....X.......X...','................']} },
    ratchet:{SNR:{w:.15,k:[2]}}, fill:{p:.3, voices:[['SNR'],['THI','TLO']]} },

  { name:'Go-Go', bpm:[95,105], shuffle:{res:16,pct:[58,62]}, lay:{SNR:1},
    rows:{ BAS:{v:['X.....X...X.....','X.....X...X...X.'], x:'...1...........1'},
           SNR:{v:['....X.......X...'], x:'..1....1..1....1'},
           HH: {v:['x.x.xXx.x.x.xXx.','x.x.x.x.x.x.x.x.']},
           CWB:{v:['X..X..X...X.X...','X...X...X...X...'], whole:true},
           CHI:{v:['..X...X...X...X.'], x:'.......1.......1'},
           CLO:{v:['X.....X.X.....X.']} },
    ratchet:{HH:{w:.2,k:[2]}, CHI:{w:.2,k:[2]}}, fill:{p:.3, voices:[['CHI','CLO'],['THI','TLO']]} },

  { name:'House', bpm:[120,126], shuffle:{res:16,pct:[50,54]}, human:.4,
    rows:{ BAS:{v:['X...X...X...X...']},
           CLP:{v:['....X.......X...']},
           SNR:{v:['................','....x.......x...']},
           HH: {v:['..O...O...O...O.','xxOxxxOxxxOxxxOx']},
           RS: {v:['................'], x:'...1..1...1..1..'},
           CBS:{v:['................','xxxxxxxxxxxxxxxx']} },
    ratchet:{CLP:{w:.2,k:[2]}, HH:{w:.15,k:[2]}}, fill:{p:.2, voices:[['CLP'],['SNR']]} },

  { name:'French House', bpm:[120,128], shuffle:{res:16,pct:[54,58]}, human:.5,
    rows:{ BAS:{v:['X...X...X...X...'], x:'..............1.'},
           CLP:{v:['....X.......X...']},
           SNR:{v:['....X.......X...','................']},
           HH: {v:['xxOxxxOxxxOxxxOx','..O...O...O...O.','x.O.x.O.x.O.x.O.']},
           TMB:{v:['x.x.x.x.x.x.x.x.','xxXxxxXxxxXxxxXx','................']},
           CBS:{v:['................','xxxxxxxxxxxxxxxx']} },
    ratchet:{HH:{w:.2,k:[2]}, CLP:{w:.15,k:[2]}}, fill:{p:.25, voices:[['SNR'],['CLP']]} },

  { name:'Vaporwave', bpm:[60,85], shuffle:{res:16,pct:[54,58]}, lay:{SNR:1, CLP:1}, human:.7,
    rows:{ BAS:{v:['X.........X.....','X......X..X.....','X.....X.........'], x:'.............1..'},
           SNR:{v:['........X.......','....X.......X...']},
           CLP:{v:['........X.......','................']},
           HH: {v:['x.x.x.x.x.x.x.x.','x...x...x...x...'], x:'..........b.....'},
           TMB:{v:['x...x...x...x...','................']},
           CWB:{v:['................'], x:'......1.........'} },
    ratchet:{HH:{w:.2,k:[2,3]}}, fill:{p:.15, voices:[['THI','TLO']]} },

  { name:'Ambient', bpm:[60,90], shuffle:{res:16,pct:[50,54]},
    rows:{ BAS:{v:['X...............','X.......x.......']},
           CBS:{v:['x...x...x...x...','................'], x:'..1...1...1...1.'},
           HH: {v:['................','x.......x.......'], x:'....1.......1...'},
           RS: {v:['................'], x:'......1.......1.'},
           CHI:{v:['................'], x:'..1.......1.....'},
           CLO:{v:['................'], x:'........1.......'},
           TMB:{v:['................'], x:'..........1.....'} },
    ratchet:{CBS:{w:.1,k:[2]}, HH:{w:.1,k:[2]}}, fill:{p:.1, voices:[['CHI','CLO']]} },

  { name:'Random', random:true },
];

// Tempo, ratchets, nudges and fills fall back to these when a style leaves them out
const AP_DEFAULTS = {human:1, lay:{}, ratchet:{}, fill:{p:0, voices:[]}, shuffle:{res:16,pct:[50]}};
const AP_FILL_SHAPES = ['XXXX','.XXX','X.XX','XX.X','..XX'];

// Autopilot state: the style the grid was generated in, and per-step random draws, so moving a
// slider changes the same pattern consistently (more ratchet = the same ones plus more).
let apGen = null; // {style: index, r, k, g} — r: ratchet draw 0..1, k: repeat count, g: nudge −1..1
let apShuffle = 50, apRatchet = 25, apNudge = 30, apGroove = 0;
let apAutoShuffle = true;
let apAutoTempo = true;
let apConfirmed = false; // asked once whether to replace the grid

function apStyle(i) {
  const st = AP_STYLES[i] || AP_STYLES[0];
  return {...AP_DEFAULTS, ...st};
}
const apPick = a => a[Math.floor(Math.random()*a.length)];

// Per-step random draws for the sliders, and a ratchet count from the style for each
function apDraws(styleIdx) {
  const st = apStyle(styleIdx);
  const ks = Array.from({length:SEQ_NV}, (_,v) => {
    const name = Object.keys(AP_V).find(n => AP_V[n] === v);
    return st.ratchet[name]?.k || [2];
  });
  return {
    style: styleIdx,
    r: Array.from({length:SEQ_NV}, () => Array.from({length:32}, () => Math.random())),
    k: Array.from({length:SEQ_NV}, (_,v) => Array.from({length:32}, () => apPick(ks[v]))),
    g: Array.from({length:SEQ_NV}, () => Array.from({length:32}, () => Math.random()+Math.random()-1)),
    gl: Array.from({length:32}, () => Math.random()), // Grooviness: loud or soft
    go: Array.from({length:32}, () => Math.random()), // Grooviness: open
    hhBase: {}, hhApplied: {},
    weights: Array.from({length:SEQ_NV}, (_,v) => {
      const name = Object.keys(AP_V).find(n => AP_V[n] === v);
      return st.random ? .2 : (st.ratchet[name]?.w || 0);
    }),
    lay: Array.from({length:SEQ_NV}, (_,v) => {
      const name = Object.keys(AP_V).find(n => AP_V[n] === v);
      return st.lay[name] || 0;
    }),
    human: st.human,
    res: st.shuffle.res,
  };
}

function apHit(v, c) {
  if (c === 'O') return SEQ_HAS_OPEN[v] ? SEQ_OPEN : SEQ_LOUD;
  if (SEQ_BIN[v]) return SEQ_LOUD;
  return c === 'X' ? SEQ_LOUD : SEQ_SOFT;
}

// How much a hit matters to the groove, so Generate can start minimal and More / Less can add
// and take away in a sensible order: the beat before the offbeats before the 16ths, bass and
// backbeat before hi-hat before percussion, the style's own hits before its optional ones.
const AP_VOICE_RANK = [1, 1, .85, .9, .7, .7, .6, .6, .8, .8, .8, .9];
const AP_START = .8;   // Generate starts with the hits ranked at least this
const AP_STEPS = 8;    // More from the start to the style's whole pattern takes about this many presses
function apRank(v, s, val, optional) {
  const pos = s === 0 ? 1.2 : s%16 === 0 ? 1.1 : s%4 === 0 ? 1 : s%2 === 0 ? .75 : .55; // the 1 first
  return pos*AP_VOICE_RANK[v]*(val === SEQ_SOFT ? .85 : 1)*(optional ? .55 : 1) + Math.random()*.08;
}

// Every hit the style could play (a row marked whole, like a clave, comes and goes as one figure) in seqNS steps, most important first: [{v, s, val}]
function apCandidates(styleIdx) {
  const st = apStyle(styleIdx), n = seqNS;
  const best = new Map(); // "v,s" → candidate; a step keeps its most important hit
  const add = (v, s, val, rank) => {
    const key = v+','+s, cur = best.get(key);
    if (!cur || rank > cur.rank) best.set(key, {v, s, val, rank});
  };
  if (st.random) {
    const voices = Object.values(AP_V).sort(() => Math.random()-.5).slice(0, 3+Math.floor(Math.random()*4));
    if (!voices.includes(AP_V.BAS)) voices.push(AP_V.BAS);
    voices.forEach(v => {
      const d = .15 + Math.random()*.3;
      for (let s = 0; s < n; s++) if (Math.random() < d) {
        const val = apHit(v, Math.random() < .6 ? 'X' : 'x');
        add(v, s, val, apRank(v, s, val, false));
      }
    });
    add(AP_V.BAS, 0, SEQ_LOUD, 2);
  } else {
    for (const [name, row] of Object.entries(st.rows)) {
      const v = AP_V[name], pat = apPick(row.v);
      const whole = row.whole ? apRank(v, 0, SEQ_LOUD, false) : 0;
      for (let s = 0; s < n; s++) {
        const c = pat[s % pat.length];
        if (c !== '.') { const val = apHit(v, c); add(v, s, val, whole || apRank(v, s, val, false)); continue; }
        const x = row.x ? row.x[s % row.x.length] : '.';
        let p = 0, lvl = 'x';
        if (x >= '1' && x <= '9') p = +x/10;
        else if (x >= 'A' && x <= 'I') { p = (x.charCodeAt(0)-64)/10; lvl = 'X'; }
        else if (x >= 'a' && x <= 'i') { p = (x.charCodeAt(0)-96)/10; lvl = 'O'; }
        if (p && Math.random() < p) { const val = apHit(v, lvl); add(v, s, val, apRank(v, s, val, true)); }
      }
    }
    // A fill over the last 4 steps (one instrument rolls; two or three run down in pitch),
    // among the last hits More adds
    if (n >= 8 && st.fill.voices.length && Math.random() < st.fill.p) {
      const voices = apPick(st.fill.voices).map(nm => AP_V[nm]), shape = apPick(AP_FILL_SHAPES);
      for (let i = 0; i < 4; i++) {
        const s = n-4+i;
        if (shape[i] === '.' || (st.shuffle.res === 8 && s%2)) continue; // 8th-note shuffle: fill on the 8ths
        const v = voices[Math.min(voices.length-1, Math.floor(i*voices.length/4))];
        add(v, s, apHit(v, voices.length === 1 && i < 2 ? 'x' : 'X'), .2 + Math.random()*.1);
      }
    }
  }
  // Tom Hi and Lo (and Conga Hi and Lo) are one sample at two pitches: one of them per step
  for (const [hi, lo] of [[AP_V.THI, AP_V.TLO], [AP_V.CHI, AP_V.CLO]])
    for (let s = 0; s < n; s++) if (best.has(hi+','+s) && best.has(lo+','+s)) best.delete(hi+','+s);
  return [...best.values()].sort((a, b) => b.rank - a.rank);
}

// Can hit c go into the grid: its step is free, and its pitch partner isn't playing there
function apFits(c) {
  if (seqSteps[c.v][c.s] !== SEQ_OFF) return false;
  const partner = {[AP_V.THI]:AP_V.TLO, [AP_V.TLO]:AP_V.THI, [AP_V.CHI]:AP_V.CLO, [AP_V.CLO]:AP_V.CHI}[c.v];
  return partner === undefined || seqSteps[partner][c.s] === SEQ_OFF;
}
const apIsOn = c => seqSteps[c.v][c.s] === c.val;
function apStepSize() { return apGen.step; }
// A press takes whole figures: hits of a whole row share one rank, so add the rest of it
const apWithFigures = (picked, pool) => { const r = new Set(picked.map(c => c.rank)); return pool.filter(c => r.has(c.rank)); };

// More: the next most important hits that aren't playing yet. Less: the least important
// playing ones (hits you added by hand aren't on the list, so they stay).
// Empty steps a hit could go on: [{v, s}]
function apRoom() {
  const out = [];
  for (let v = 0; v < SEQ_NV; v++) for (let s = 0; s < seqNS; s++) if (apFits({v, s})) out.push({v, s});
  return out;
}
// A random hit for an empty step: mostly loud, sometimes an open hi-hat
function apRandomHit(v) {
  return apHit(v, v === AP_V.HH && Math.random() < .2 ? 'O' : Math.random() < .6 ? 'X' : 'x');
}

// Past what the style calls for, More keeps going: random hits on any empty step, three times
// as likely on the style's own instruments. They join the end of the list, so Less takes them
// away first.
function apExtend(count) {
  const st = apStyle(apGen.style), own = st.random ? null : new Set(Object.keys(st.rows).map(n => AP_V[n]));
  // 8th-note shuffle: on the 8ths only, as a 16th after a late 8th would sound with it
  let room = apRoom().filter(c => st.shuffle.res !== 8 || c.s%2 === 0), low = Math.min(0, ...apGen.order.map(c => c.rank));
  for (let i = 0; i < count && room.length; i++) {
    const w = room.map(c => !own || own.has(c.v) ? 3 : 1), sum = w.reduce((a, b) => a+b, 0);
    let r = Math.random()*sum, k = 0;
    while (r >= w[k]) r -= w[k++];
    const {v, s} = room[k];
    low -= .001;
    apGen.order.push({v, s, val: apRandomHit(v), rank: low});
    room = room.filter(c => c.s !== s || (c.v !== v && !apPartners(c.v, v)));
  }
}
const apPartners = (a, b) => [[AP_V.THI, AP_V.TLO], [AP_V.CHI, AP_V.CLO]].some(([h, l]) => (a === h && b === l) || (a === l && b === h));

function apMore() {
  if (!apGen?.order) return;
  let fits = apGen.order.filter(apFits);
  if (fits.length < apStepSize()) { apExtend(apStepSize() - fits.length); fits = apGen.order.filter(apFits); }
  const add = apWithFigures(fits.slice(0, apStepSize()), fits);
  if (!add.length) { seqShowStatus('Autopilot: the grid is full'); return; }
  seqPushUndo();
  add.forEach(c => seqSteps[c.v][c.s] = c.val);
  apAfterDensity('More');
}
function apLess() {
  if (!apGen?.order) return;
  const on = apGen.order.filter(apIsOn);
  let drop = apWithFigures(on.slice(Math.max(1, on.length - apStepSize())), on);
  if (drop.length >= on.length) drop = on.slice(1); // always keep the most important hit
  if (!drop.length) return;
  seqPushUndo();
  drop.forEach(c => seqSteps[c.v][c.s] = SEQ_OFF);
  apAfterDensity('Less');
}
// I Feel Lucky: drops the Hits slider's number of random hits on random instruments, on top of
// what's there. They count as hand-added: Less leaves them.
let apLuckyHits = 4;
function apLucky() {
  let room = apRoom();
  if (!room.length) { seqShowStatus('I Feel Lucky: the grid is full'); return; }
  seqPushUndo();
  let n = 0;
  for (; n < apLuckyHits && room.length; n++) {
    const {v, s} = room[Math.floor(Math.random()*room.length)];
    seqSteps[v][s] = apRandomHit(v);
    room = room.filter(c => c.s !== s || (c.v !== v && !apPartners(c.v, v)));
  }
  if (apGen?.order) apApplyFeel(); // a generated pattern's feel takes them in too
  apUpdateControls(); seqBuildGrid();
  seqShowStatus(`I Feel Lucky: ${n} random hit${n === 1 ? '' : 's'}`);
}

function apAfterDensity(what) {
  apApplyFeel(); apUpdateControls(); seqBuildGrid();
  const on = apGen.order.filter(apIsOn).length;
  seqShowStatus(`Autopilot: ${what} — ${on} hits`+(on > apGen.styleHits ? ` (${on - apGen.styleHits} past the style)` : ''));
}

// Sliders → grid. Each acts on every hit in the grid, using the draws made when it was generated.
function apEnsureDraws() {
  if (!apGen) apGen = apDraws(+(document.getElementById('seqApStyle')?.value || 0));
}
// Ratchet and Nudge together, so that what's written reads back as it plays: a burst never runs
// into the instrument's next hit, a ratcheted downbeat isn't pulled early past the pattern's
// start, and two hits in a row stay at least half a step apart (else neither is nudged).
// Grooviness: the hi-hat's dynamics over the pattern. At 0% each hat keeps the level it was
// generated or set at; going up, accents move onto the beat and build through each bar, and
// more offbeat hats open, most near the end of a bar. A hat changed by hand since takes the
// new level as its own.
function apApplyGroove() {
  const g = apGroove/100, base = apGen.hhBase, applied = apGen.hhApplied, HH = AP_V.HH;
  for (let s = 0; s < 32; s++) {
    const val = seqSteps[HH][s];
    if (val === SEQ_OFF || s >= seqNS) { delete base[s]; delete applied[s]; continue; }
    if (applied[s] !== val) base[s] = val;
    let out = base[s];
    if (g > 0) {
      const pos = s%4 === 0 ? 1 : s%2 === 0 ? .55 : .25, swell = (s%16)/15;
      const loud = base[s] === SEQ_SOFT ? 0 : 1;
      out = apGen.gl[s] < loud*(1-g) + g*Math.min(1, pos + .25*swell) ? SEQ_LOUD : SEQ_SOFT;
      const pOpen = g*(s%4 === 2 ? .35 : s%2 ? .08 : 0)*(1 + swell);
      if ((base[s] === SEQ_OPEN && apGen.go[s] >= g*.5) || apGen.go[s] < pOpen) out = SEQ_OPEN;
    }
    seqSteps[HH][s] = applied[s] = out;
  }
}

function apApplyFeel() {
  apEnsureDraws();
  apApplyGroove();
  const n = seqNS, on = (v, s) => s < n && seqSteps[v][s] !== SEQ_OFF;
  for (let v = 0; v < SEQ_NV; v++) {
    const p = Math.min(1, apGen.weights[v]*apRatchet/50);
    for (let s = 0; s < 32; s++) {
      seqRatchet[v][s] = 1; seqShifts[v][s] = 0;
      if (!on(v, s)) continue;
      if (apGen.r[v][s] < p && !on(v, s+1)) seqRatchet[v][s] = apGen.k[v][s];
      const t = Math.round(apNudge/100*(apGen.g[v][s]*SEQ_MAX_NUDGE*apGen.human + apGen.lay[v]));
      seqShifts[v][s] = Math.max(s === 0 && seqRatchet[v][s] > 1 ? 0 : -SEQ_MAX_NUDGE, Math.min(SEQ_MAX_NUDGE, t));
    }
    for (let s = 0; s+1 < n; s++) {
      if (!on(v, s) || !on(v, s+1)) continue;
      const last = Math.max(...seqHitTimes(v, s)), next = SEQ_AUTO_CORR + seqHitOffset(v, s+1);
      if (next-last < SEQ_AUTO_CORR/2) { seqShifts[v][s] = 0; seqShifts[v][s+1] = 0; }
    }
  }
  apResolveClashes();
}
// The Luma-1 plays one tom pitch, one conga pitch and one level per voice on a tick (the Pattern
// Editor refuses such edits, see seqGuardPitch). Ratchets, nudges and shuffle can bring two such
// hits onto one tick: the low (or later) one goes back on the grid without a ratchet, and if
// that's not enough it is left out.
function apResolveClashes() {
  if (typeof seqPitchClashTicks !== 'function') return;
  const total = seqNS*SEQ_AUTO_CORR+seqLenAdjust;
  const stepsAt = (v, t) => { const out = [];
    for (let s = 0; s < seqNS; s++) if (seqSteps[v][s] !== SEQ_OFF &&
        seqHitTimes(v, s).some(x => ((s*SEQ_AUTO_CORR+x)%total+total)%total === t)) out.push(s);
    return out; };
  for (let guard = 0; guard < 200; guard++) {
    const c = seqPitchClashTicks()[0];
    if (!c) return;
    const v = c.hi !== undefined ? c.lo : c.v;
    const steps = stepsAt(v, c.t), s = steps[steps.length-1];
    if (s === undefined) return;
    if (seqShifts[v][s] || seqRatchet[v][s] > 1) { seqShifts[v][s] = 0; seqRatchet[v][s] = 1; }
    else seqSteps[v][s] = SEQ_OFF;
  }
}
function apApplyShuffle() {
  apEnsureDraws();
  seqRowShuffle = seqRowShuffle.map(() => ({res: apGen.res, pct: apShuffle}));
  apApplyFeel();
}

function apShuffleText() {
  return apShuffle <= 50 ? '50%' : `${apGen?.res || 16} · ${apShuffle}%`;
}
function apUpdateControls() {
  const set = (id, val, txt) => {
    const sl = document.getElementById(id); if (sl) sl.value = val;
    const lb = document.getElementById(id+'Lbl'); if (lb) lb.textContent = txt;
  };
  set('seqApShuffle', apShuffle, apShuffleText());
  set('seqApRatchet', apRatchet, apRatchet+'%');
  set('seqApNudge', apNudge, apNudge+'%');
  set('seqApGroove', apGroove, apGroove+'%');
  const tempo = document.getElementById('seqApAutoTempo');
  if (tempo) { tempo.value = apAutoTempo ? 'Auto Tempo On' : 'Auto Tempo Off'; tempo.classList.toggle('loop_active', apAutoTempo); }
  const more = document.getElementById('seqApMore'), less = document.getElementById('seqApLess');
  if (more) more.disabled = !apGen?.order;
  if (less) less.disabled = !apGen?.order || apGen.order.filter(apIsOn).length <= 1;
  const auto = document.getElementById('seqApAutoShuf');
  if (auto) { auto.value = apAutoShuffle ? 'Auto Shuffle On' : 'Auto Shuffle Off'; auto.classList.toggle('loop_active', apAutoShuffle); }
}

// Generate: asks once, then replaces the grid with a new pattern in the chosen style
function apGenerate() {
  const idx = +(document.getElementById('seqApStyle')?.value || 0);
  if (!apConfirmed) {
    if (!confirm('Autopilot clears the grid and replaces it with a new pattern. '+
      'Undo brings the old one back. Generate a pattern?')) return false;
    apConfirmed = true;
  }
  seqPushUndo();
  const st = apStyle(idx);
  apGen = apDraws(idx);
  // Start minimal: only the hits that matter most (at least 4); More and Less go from there
  apGen.order = apCandidates(idx);
  apGen.styleHits = apGen.order.length;
  apGen.step = Math.max(2, Math.round(apGen.order.length/AP_STEPS));
  const start = Math.max(Math.min(4, apGen.order.length), apGen.order.filter(c => c.rank >= AP_START).length);
  for (let v = 0; v < SEQ_NV; v++) for (let s = 0; s < 32; s++) seqSteps[v][s] = SEQ_OFF;
  apGen.order.slice(0, start).forEach(c => seqSteps[c.v][c.s] = c.val);
  seqExtraE = new Map(); seqLongPattern = null; seqLenAdjust = 0;
  if (apAutoShuffle) apShuffle = apPick(st.shuffle.pct);
  if (apAutoTempo && st.bpm) seqSetBpm(st.bpm[0] + Math.floor(Math.random()*(st.bpm[1]-st.bpm[0]+1)));
  apApplyShuffle();
  apUpdateControls();
  seqBuildGrid();
  seqShowStatus(`Autopilot: ${st.name}, ${seqNS} steps`+(apAutoTempo && st.bpm ? ` at ${seqBpm} BPM`
    : st.bpm ? ` — sounds best at ${st.bpm[0]}–${st.bpm[1]} BPM` : ''));
  return true;
}

function apInit() {
  const sel = document.getElementById('seqApStyle');
  if (sel) sel.innerHTML = AP_STYLES.map((s,i) => `<option value="${i}">${s.name}</option>`).join('');
  document.getElementById('seqApGenBtn')?.addEventListener('click', apGenerate);
  document.getElementById('seqApMore')?.addEventListener('click', apMore);
  document.getElementById('seqApLucky')?.addEventListener('click', apLucky);
  const luckyN = document.getElementById('seqApLuckyN');
  luckyN?.addEventListener('input', () => {
    apLuckyHits = +luckyN.value;
    const lb = document.getElementById('seqApLuckyNLbl'); if (lb) lb.textContent = apLuckyHits;
  });
  document.getElementById('seqApLess')?.addEventListener('click', apLess);
  document.getElementById('seqApAutoTempo')?.addEventListener('click', () => {
    apAutoTempo = !apAutoTempo; apUpdateControls();
  });
  document.getElementById('seqApAutoShuf')?.addEventListener('click', () => {
    apAutoShuffle = !apAutoShuffle; apUpdateControls();
  });
  // A slider drag is one undo step: the state before it is saved when the drag starts
  const slider = (id, setv, apply, what) => {
    const sl = document.getElementById(id); if (!sl) return;
    let dragging = false;
    sl.addEventListener('input', () => {
      if (!dragging) { seqPushUndo(); dragging = true; }
      setv(+sl.value); apply(); apUpdateControls();
      seqBuildGrid();
      seqShowStatus(what());
    });
    // it keeps focus, so ← and → nudge it (each press its own Undo step)
    sl.addEventListener('change', () => { dragging = false; });
  };
  slider('seqApShuffle', x => apShuffle = x, apApplyShuffle, () => `Autopilot: shuffle ${apShuffleText()} on every instrument`);
  slider('seqApRatchet', x => apRatchet = x, apApplyFeel, () => `Autopilot: ratchet ${apRatchet}%`);
  slider('seqApNudge', x => apNudge = x, apApplyFeel, () => `Autopilot: nudge ${apNudge}%`);
  slider('seqApGroove', x => apGroove = x, apApplyFeel, () => `Autopilot: grooviness ${apGroove}%`);
  document.getElementById('seqUndoBtn')?.addEventListener('click', seqUndo);
  document.getElementById('seqRedoBtn')?.addEventListener('click', seqRedo);
  apUpdateControls();
  seqUpdateUndoButtons();
}
