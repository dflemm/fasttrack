// engine/src/engine.ts
var SEATS = 6;
var SECTION = 14;
var TRACK = SEATS * SECTION;
var HOME_LEN = 4;
var HAND_SIZE = 5;
var HOME_ENTRANCE_OFFSET = 7;
var PEN_EXIT_OFFSET = 9;
var DEFAULT_RULES = { jackSwapNeedsOwnPeg: true, cornerIsFastTrack: true, jokerBackOne: false };
var PLAY_AGAIN = /* @__PURE__ */ new Set(["A", "JK", "K", "Q", "J", "6"]);
var SEATS_FOR = {
  2: [0, 3],
  3: [0, 2, 4],
  4: [0, 1, 3, 4],
  5: [0, 1, 2, 3, 4],
  6: [0, 1, 2, 3, 4, 5]
};
var ftIndex = (seat) => (seat % SEATS + SEATS) % SEATS * SECTION;
var homeEntrance = (seat) => seat * SECTION + HOME_ENTRANCE_OFFSET;
var penExit = (seat) => seat * SECTION + PEN_EXIT_OFFSET;
var isFT = (idx) => idx % SECTION === 0;
var wrap = (i) => (i % TRACK + TRACK) % TRACK;
function cardValue(rank) {
  switch (rank) {
    case "A":
    case "JK":
    case "J":
    case "Q":
    case "K":
      return 1;
    default:
      return parseInt(rank, 10);
  }
}
function rand(state) {
  let t = state.rng = state.rng + 1831565813 | 0;
  t = Math.imul(t ^ t >>> 15, t | 1);
  t ^= t + Math.imul(t ^ t >>> 7, t | 61);
  return ((t ^ t >>> 14) >>> 0) / 4294967296;
}
function shuffle(state, a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand(state) * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function newDeck() {
  const ranks = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
  const suits = ["S", "H", "D", "C"];
  const d = [];
  let id = 0;
  for (const s of suits) for (const r of ranks) d.push({ id: id++, rank: r, suit: s });
  d.push({ id: id++, rank: "JK", suit: null }, { id: id++, rank: "JK", suit: null });
  return d;
}
var CUT_ORDER = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A", "JK"];
function createGame(opts) {
  const n = opts.players.length;
  const seats = SEATS_FOR[n];
  if (!seats) throw new Error("Fast Track needs 2 to 6 players");
  const double = opts.double === true && (n === 4 || n === 6);
  const cols = opts.colors;
  const colorsOk = Array.isArray(cols) && cols.length === n && new Set(cols).size === n && cols.every((c) => Number.isInteger(c) && c >= 0 && c < SEATS);
  const state = {
    rules: { ...DEFAULT_RULES, ...opts.rules || {} },
    ...double ? { double: true } : {},
    ...colorsOk ? { colors: [...cols] } : {},
    ...opts.botLevel === "easy" || opts.botLevel === "hard" ? { botLevel: opts.botLevel } : {},
    teams: double || opts.teams === "pairs" && (n === 4 || n === 6) ? Array.from({ length: n }, (_, i) => i % (n / 2)) : opts.teams === "triples" && n === 6 ? Array.from({ length: n }, (_, i) => i % 2) : null,
    players: [],
    turn: 0,
    winner: null,
    winners: [],
    rng: (opts.seed ?? Math.floor(Math.random() * 2 ** 31)) | 0,
    cuts: [],
    moveCount: 0
  };
  opts.players.forEach((pl, i) => {
    const deck = shuffle(state, newDeck());
    state.players.push({
      seat: seats[i],
      name: pl.name,
      bot: !!pl.bot,
      deck,
      hand: [],
      discard: [],
      pegs: [0, 1, 2, 3].map((s) => ({ zone: "pen", idx: s, fast: false }))
    });
  });
  if (double) for (let i = n / 2; i < n; i++) state.players[i].deck = clone(state.players[i - n / 2].deck);
  let contenders = state.players.map((_, i) => i).filter((i) => !double || i < n / 2);
  while (contenders.length > 1) {
    const round = contenders.map((p) => {
      const d = state.players[p].deck;
      return { p, card: d[Math.floor(rand(state) * d.length)] };
    });
    state.cuts = round;
    const best = Math.max(...round.map((c) => CUT_ORDER.indexOf(c.card.rank)));
    contenders = round.filter((c) => CUT_ORDER.indexOf(c.card.rank) === best).map((c) => c.p);
  }
  state.turn = contenders[0];
  for (let p = 0; p < (double ? n / 2 : n); p++) {
    drawTo(state, p, HAND_SIZE);
    shareCards(state, p);
  }
  return state;
}
function shareCards(state, p) {
  if (!state.double) return;
  const n = state.players.length, a = state.players[p], b = state.players[(p + n / 2) % n];
  b.deck = clone(a.deck);
  b.hand = clone(a.hand);
  b.discard = clone(a.discard);
}
function drawTo(state, p, size) {
  const pl = state.players[p];
  while (pl.hand.length < size) {
    if (pl.deck.length === 0) {
      if (pl.discard.length === 0) break;
      pl.deck = shuffle(state, pl.discard);
      pl.discard = [];
    }
    pl.hand.push(pl.deck.pop());
  }
}
function occupant(state, zone, idx, seat) {
  for (let p = 0; p < state.players.length; p++) {
    const pl = state.players[p];
    if (zone === "home" && pl.seat !== seat) continue;
    for (let g = 0; g < pl.pegs.length; g++) {
      const peg = pl.pegs[g];
      if (peg.zone === zone && peg.idx === idx) return { p, g };
    }
  }
  return null;
}
function landing(state, p, pos) {
  const occ = occupant(state, pos.zone, pos.idx, pos.seat);
  if (!occ) return { ok: true, bump: null };
  if (occ.p === p) return { ok: false, bump: null };
  return { ok: true, bump: occ };
}
function walkForward(state, p, g, n, route) {
  const pl = state.players[p];
  const seat = pl.seat;
  const peg = pl.pegs[g];
  let cur = { zone: peg.zone, idx: peg.idx, seat };
  const path = [];
  for (let k = 0; k < n; k++) {
    let next;
    if (cur.zone === "home") {
      if (cur.idx + 1 >= HOME_LEN) return { path: null, ownBlocked: false };
      next = { zone: "home", idx: cur.idx + 1, seat };
    } else if (route === "fast" && isFT(cur.idx) && cur.idx !== ftIndex(seat)) {
      next = { zone: "main", idx: wrap(cur.idx + SECTION) };
    } else if (cur.idx === homeEntrance(seat)) {
      next = { zone: "home", idx: 0, seat };
    } else {
      next = { zone: "main", idx: wrap(cur.idx + 1) };
    }
    const occ = occupant(state, next.zone, next.idx, next.seat);
    if (occ && occ.p === p) return { path: null, ownBlocked: true };
    path.push(next);
    cur = next;
  }
  return { path, ownBlocked: false };
}
function cornerFlags(state, seat, idx) {
  if (!isFT(idx) || state.rules.cornerIsFastTrack === false) return { fast: false };
  if (idx === ftIndex(seat) || idx === ftIndex(seat + 1)) return { fast: false, landed: true };
  return { fast: true };
}
function genForward(state, p, g, n) {
  const pl = state.players[p];
  const peg = pl.pegs[g];
  const out = { dests: [], ownBlocked: false };
  if (peg.zone === "pen" || peg.zone === "bull") return out;
  const atFT = peg.zone === "main" && isFT(peg.idx);
  const atOwnFT = atFT && peg.idx === ftIndex(pl.seat);
  const routes = [];
  if (peg.zone === "home" || !atFT || atOwnFT) routes.push("main");
  else if (peg.fast) routes.push("fast");
  else routes.push("main", "fast");
  for (const route of routes) {
    const w = walkForward(state, p, g, n, route);
    if (w.ownBlocked) out.ownBlocked = true;
    if (w.path) {
      const end = w.path[w.path.length - 1];
      const hopped = route === "fast" && end.zone === "main" && isFT(end.idx);
      const land = landing(state, p, end);
      const flags = hopped ? { fast: true } : end.zone === "main" ? cornerFlags(state, pl.seat, end.idx) : { fast: false };
      if (land.ok && !out.dests.some((d) => d.to.zone === end.zone && d.to.idx === end.idx)) out.dests.push({ to: { zone: end.zone, idx: end.idx, ...flags }, path: w.path, bump: land.bump });
    }
    if (route === "main" && peg.zone === "main" && n >= 2) {
      const w2 = walkForward(state, p, g, n - 1, "main");
      if (w2.path) {
        const end = w2.path[w2.path.length - 1];
        if (end.zone === "main" && isFT(end.idx)) {
          const land = landing(state, p, { zone: "bull", idx: 0 });
          if (land.ok) {
            out.dests.push({
              to: { zone: "bull", idx: 0, fast: false },
              path: [...w2.path, { zone: "bull", idx: 0 }],
              bump: land.bump
            });
          }
        }
      }
    }
  }
  return out;
}
function genBackward(state, p, g, n) {
  const pl = state.players[p];
  const peg = pl.pegs[g];
  const out = { dests: [], ownBlocked: false };
  if (peg.zone !== "main") return out;
  if (peg.fast && peg.idx !== ftIndex(pl.seat + 1)) return out;
  const path = [];
  let idx = peg.idx;
  let blockedAt = -1;
  for (let k = 0; k < n; k++) {
    idx = wrap(idx - 1);
    const occ = occupant(state, "main", idx);
    if (occ && occ.p === p) {
      blockedAt = k;
      break;
    }
    path.push({ zone: "main", idx });
  }
  if (blockedAt >= 0) out.ownBlocked = true;
  if (blockedAt < 0) {
    const end = path[path.length - 1];
    const land = landing(state, p, end);
    if (land.ok) out.dests.push({ to: { zone: "main", idx: end.idx, ...cornerFlags(state, pl.seat, end.idx) }, path, bump: land.bump });
    if (n >= 2 && isFT(path[n - 2].idx)) {
      const bull = landing(state, p, { zone: "bull", idx: 0 });
      if (bull.ok) out.dests.push({ to: { zone: "bull", idx: 0, fast: false }, path: [...path.slice(0, n - 1), { zone: "bull", idx: 0 }], bump: bull.bump });
    }
  } else if (n >= 2 && blockedAt === n - 1 && isFT(path[n - 2].idx)) {
    const bull = landing(state, p, { zone: "bull", idx: 0 });
    if (bull.ok) out.dests.push({ to: { zone: "bull", idx: 0, fast: false }, path: [...path, { zone: "bull", idx: 0 }], bump: bull.bump });
  }
  return out;
}
function mates(state, p) {
  if (!state.teams) return [p];
  const out = [];
  state.teams.forEach((t, i) => {
    if (t === state.teams[p]) out.push(i);
  });
  return out;
}
function fastHops(state, p, g) {
  const pl = state.players[p], peg = pl.pegs[g];
  if (peg.zone !== "main" || !peg.fast && !peg.landed) return null;
  return ((ftIndex(pl.seat) - peg.idx) / SECTION % SEATS + SEATS) % SEATS;
}
function priorityFastPeg(state, p) {
  let best = null, bestHops = 99;
  for (let g = 0; g < 4; g++) {
    const h = fastHops(state, p, g);
    if (h !== null && h < bestHops) {
      bestHops = h;
      best = g;
    }
  }
  return best;
}
function priorityFastRef(state, p) {
  let best = null, bestHops = 99;
  for (const o of mates(state, p)) for (let g = 0; g < 4; g++) {
    const h = fastHops(state, o, g);
    if (h !== null && h < bestHops) {
      bestHops = h;
      best = { p: o, g };
    }
  }
  return best;
}
function clone(x) {
  return JSON.parse(JSON.stringify(x));
}
function place(state, p, g, to, bump) {
  if (bump) state.players[bump.p].pegs[bump.g] = { zone: "pen", idx: bump.g, fast: false };
  state.players[p].pegs[g] = { zone: to.zone, idx: to.idx, fast: to.fast, ...to.landed ? { landed: true } : {} };
}
var posKey = (t) => `${t.zone}.${t.idx}`;
function legalMoves(state, cardId) {
  const p = state.turn;
  const pl = state.players[p];
  const card = pl.hand.find((c) => c.id === cardId);
  if (!card || state.winner !== null) return [];
  const rank = card.rank;
  const n = cardValue(rank);
  const team = mates(state, p);
  const P = priorityFastRef(state, p);
  const same = (a, b) => !!b && a.p === b.p && a.g === b.g;
  const all = [];
  for (const o of team) for (let g = 0; g < 4; g++) all.push({ p: o, g });
  const cands = P ? [P] : all;
  const ref = (r) => r.p === p ? `${r.g}` : `${r.p}.${r.g}`;
  let ownBlocked = false;
  const moves = [];
  const single = (dir, r, d) => ({
    key: `m:${dir}:${ref(r)}>${posKey(d.to)}`,
    type: "move",
    dir,
    parts: [{ p: r.p, g: r.g, to: d.to, path: d.path, bump: d.bump }]
  });
  const backward = (steps) => {
    const out = [];
    for (const r of cands) {
      const gen = genBackward(state, r.p, r.g, steps);
      if (same(r, P) && gen.ownBlocked) ownBlocked = true;
      for (const d of gen.dests) out.push(single("back", r, d));
    }
    return out;
  };
  const dead = () => P && ownBlocked ? [{ key: `pen:${ref(P)}`, type: "penalty", p: P.p, g: P.g }] : [{ key: "none", type: "none" }];
  if (rank === "4") {
    const back2 = backward(n);
    return back2.length ? back2 : dead();
  }
  for (const r of cands) {
    const gen = genForward(state, r.p, r.g, n);
    if (same(r, P) && gen.ownBlocked) ownBlocked = true;
    for (const d of gen.dests) moves.push(single("fwd", r, d));
  }
  if (rank === "7") {
    for (const a of cands) {
      for (let first = 1; first <= 6; first++) {
        for (const dA of genForward(state, a.p, a.g, first).dests) {
          if (dA.to.zone === "main" && isFT(dA.to.idx)) continue;
          const tmp = clone(state);
          place(tmp, a.p, a.g, dA.to, dA.bump);
          const P2 = priorityFastRef(tmp, p);
          for (const b of P2 ? [P2] : all) {
            if (same(b, a)) continue;
            for (const dB of genForward(tmp, b.p, b.g, 7 - first).dests) {
              moves.push({
                key: `m:fwd:${ref(a)}>${posKey(dA.to)}|${ref(b)}>${posKey(dB.to)}`,
                type: "move",
                dir: "fwd",
                parts: [
                  { p: a.p, g: a.g, to: dA.to, path: dA.path, bump: dA.bump },
                  { p: b.p, g: b.g, to: dB.to, path: dB.path, bump: dB.bump }
                ]
              });
            }
          }
        }
      }
    }
  }
  if (rank === "JK" && state.rules.jokerBackOne === true) moves.push(...backward(1));
  if (!P && (rank === "A" || rank === "JK" || rank === "6")) {
    for (const o of team) {
      const q = state.players[o], g = q.pegs.findIndex((x) => x.zone === "pen");
      if (g < 0) continue;
      const to = { zone: "main", idx: penExit(q.seat), fast: false };
      const land = landing(state, o, to);
      if (land.ok) moves.push({ key: o === p ? "x" : `x:${o}`, type: "exit", p: o, g, to, path: [{ zone: "main", idx: to.idx }], bump: land.bump });
    }
  }
  if (!P && (rank === "K" || rank === "Q" || rank === "J")) {
    for (const o of team) {
      const q = state.players[o], g = q.pegs.findIndex((x) => x.zone === "bull");
      if (g < 0) continue;
      const to = { zone: "main", idx: ftIndex(q.seat), ...cornerFlags(state, q.seat, ftIndex(q.seat)) };
      const land = landing(state, o, to);
      if (land.ok) moves.push({ key: `b:${ref({ p: o, g })}`, type: "bullExit", p: o, g, to, path: [{ zone: "main", idx: to.idx }], bump: land.bump });
    }
  }
  if (rank === "J") {
    const onBoard = [];
    state.players.forEach((q, qi) => q.pegs.forEach((peg, gi) => {
      if (peg.zone === "main" || peg.zone === "bull") onBoard.push({ p: qi, g: gi });
    }));
    for (let i = 0; i < onBoard.length; i++) {
      for (let j = i + 1; j < onBoard.length; j++) {
        const a = onBoard[i], b = onBoard[j];
        if (a.p === b.p) continue;
        if (state.rules.jackSwapNeedsOwnPeg && !team.includes(a.p) && !team.includes(b.p)) continue;
        if (P && !same(a, P) && !same(b, P)) continue;
        moves.push({ key: `s:${a.p}.${a.g}-${b.p}.${b.g}`, type: "swap", a, b });
      }
    }
  }
  if (moves.length) return moves;
  if (P && ownBlocked) return dead();
  const back = backward(n);
  return back.length ? back : dead();
}
function applyMove(prev, cardId, moveKey) {
  const move = legalMoves(prev, cardId).find((m) => m.key === moveKey);
  if (!move) throw new Error(`Illegal move ${moveKey} for card ${cardId}`);
  const state = clone(prev);
  const p = state.turn;
  const pl = state.players[p];
  const ci = pl.hand.findIndex((c) => c.id === cardId);
  const card = pl.hand.splice(ci, 1)[0];
  pl.discard.push(card);
  state.moveCount++;
  switch (move.type) {
    case "move":
      for (const part of move.parts) place(state, part.p, part.g, part.to, part.bump);
      break;
    case "exit":
    case "bullExit":
      place(state, move.p, move.g, move.to, move.bump);
      break;
    case "swap": {
      const A = state.players[move.a.p].pegs[move.a.g];
      const B = state.players[move.b.p].pegs[move.b.g];
      const a = { zone: B.zone, idx: B.idx, ...B.zone === "main" ? cornerFlags(state, state.players[move.a.p].seat, B.idx) : { fast: false } };
      const b = { zone: A.zone, idx: A.idx, ...A.zone === "main" ? cornerFlags(state, state.players[move.b.p].seat, A.idx) : { fast: false } };
      state.players[move.a.p].pegs[move.a.g] = a;
      state.players[move.b.p].pegs[move.b.g] = b;
      break;
    }
    case "penalty":
      state.players[move.p].pegs[move.g] = { zone: "pen", idx: move.g, fast: false };
      break;
    case "none":
      break;
  }
  const side = mates(state, p);
  if (side.every((o) => state.players[o].pegs.every((x) => x.zone === "home"))) {
    state.winner = p;
    state.winners = side;
    shareCards(state, p);
    return state;
  }
  if (PLAY_AGAIN.has(card.rank)) {
    if (pl.hand.length === 0) drawTo(state, p, HAND_SIZE);
  } else {
    drawTo(state, p, HAND_SIZE);
    state.turn = (p + 1) % state.players.length;
  }
  shareCards(state, p);
  return state;
}
function viewFor(state, viewer) {
  return {
    ...clone({ rules: state.rules, teams: state.teams, double: !!state.double, colors: state.colors || null, botLevel: state.botLevel || "medium", turn: state.turn, winner: state.winner, winners: state.winners, cuts: state.cuts, moveCount: state.moveCount }),
    players: state.players.map((pl, i) => ({
      seat: pl.seat,
      name: pl.name,
      bot: pl.bot,
      pegs: clone(pl.pegs),
      handCount: pl.hand.length,
      deckCount: pl.deck.length,
      lastDiscard: pl.discard.length ? pl.discard[pl.discard.length - 1] : null,
      hand: i === viewer || state.double && mates(state, viewer).includes(i) ? clone(pl.hand) : null
    }))
  };
}
function remaining(peg, seat) {
  if (peg.zone === "pen") return 95;
  if (peg.zone === "home") return (HOME_LEN - 1 - peg.idx) * 0.3;
  if (peg.zone === "bull") return 15;
  const d = wrap(homeEntrance(seat) - peg.idx);
  if (isFT(peg.idx) && peg.idx !== ftIndex(seat)) {
    const hops = ((ftIndex(seat) - peg.idx) / SECTION % SEATS + SEATS) % SEATS;
    const viaFast = hops + HOME_ENTRANCE_OFFSET;
    return 4 + (peg.fast ? viaFast : Math.min(viaFast, d));
  }
  return 4 + d;
}
function evaluate(state, p) {
  if (state.winner !== null) return state.winners.includes(p) ? 1e4 : -1e4;
  const side = mates(state, p);
  let mine = 0, theirs = 0;
  state.players.forEach((pl, i) => {
    const sum = pl.pegs.reduce((s, peg) => s + remaining(peg, pl.seat), 0);
    if (side.includes(i)) mine += sum;
    else theirs += sum;
  });
  return -mine / side.length + 0.6 * theirs / Math.max(1, state.players.length - side.length);
}
function danger(state, side) {
  let total = 0;
  for (const i of side) {
    const pl = state.players[i];
    for (const peg of pl.pegs) {
      if (peg.zone !== "main") continue;
      const stake = 95 - remaining(peg, pl.seat);
      state.players.forEach((op, oi) => {
        if (side.includes(oi)) return;
        for (const q of op.pegs) {
          if (q.zone !== "main") continue;
          const behind = wrap(peg.idx - q.idx);
          if (behind >= 1 && behind <= 10 && behind !== 4 || wrap(q.idx - peg.idx) === 4) total += stake;
        }
      });
    }
  }
  return total;
}
function evaluateHard(state, p) {
  if (state.winner !== null) return state.winners.includes(p) ? 1e4 : -1e4;
  const side = mates(state, p);
  const sums = /* @__PURE__ */ new Map();
  let mine = 0, theirs = 0;
  state.players.forEach((pl, i) => {
    const sum = pl.pegs.reduce((a, peg) => a + remaining(peg, pl.seat), 0);
    if (side.includes(i)) {
      mine += sum;
      return;
    }
    theirs += sum;
    const key = state.teams ? state.teams[i] : i;
    sums.set(key, (sums.get(key) || 0) + sum);
  });
  const others = Math.max(1, state.players.length - side.length);
  const leader = Math.min(...sums.values());
  return -mine / side.length + 0.75 * theirs / others + 0.35 * leader / side.length - 0.045 * danger(state, side) / side.length;
}
var opensPenRank = (r) => r === "A" || r === "JK" || r === "6";
function chooseBotMove(state, level) {
  const lvl = level || state.botLevel || "medium";
  const p = state.turn;
  const pl = state.players[p];
  const penCount = pl.pegs.filter((x) => x.zone === "pen").length;
  const side = mates(state, p);
  const options = (st, evalFn2) => {
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    const pens = st.players[p].pegs.filter((x) => x.zone === "pen").length;
    for (const card of st.players[p].hand) {
      if (seen.has(card.rank)) continue;
      seen.add(card.rank);
      for (const move of legalMoves(st, card.id)) {
        const next = applyMove(st, card.id, move.key);
        let score = evalFn2(next);
        if (PLAY_AGAIN.has(card.rank)) score += 1;
        if (opensPenRank(card.rank) && move.type !== "exit" && pens > 0) score -= 6;
        if (move.type === "none") score -= opensPenRank(card.rank) ? 8 : 0.5;
        out.push({ cardId: card.id, rank: card.rank, move, next, score });
      }
    }
    return out;
  };
  if (lvl === "easy") {
    let best2 = null, bestScore2 = -Infinity;
    const seen = /* @__PURE__ */ new Set();
    for (const card of pl.hand) {
      if (seen.has(card.rank)) continue;
      seen.add(card.rank);
      const liking = Math.random() * 60;
      for (const move of legalMoves(state, card.id)) {
        const bumps = move.type === "move" ? move.parts.some((x) => x.bump) : move.type === "exit" || move.type === "bullExit" ? !!move.bump : false;
        const intoHome = move.type === "move" && move.parts.some((x) => x.to.zone === "home");
        const score = liking + Math.random() * 60 + (move.type === "exit" ? 35 : 0) + (intoHome ? 25 : 0) - (bumps ? 45 : 0) - (move.type === "swap" ? 40 : 0) - (move.type === "none" || move.type === "penalty" ? 70 : 0);
        if (score > bestScore2) {
          bestScore2 = score;
          best2 = { cardId: card.id, move };
        }
      }
    }
    return best2;
  }
  if (lvl === "medium") {
    const opts = options(state, (s) => evaluate(s, p));
    let best2 = opts[0];
    for (const o of opts) if (o.score > best2.score) best2 = o;
    return { cardId: best2.cardId, move: best2.move };
  }
  const evalFn = (s) => evaluateHard(s, p);
  const follow = (st, depth) => {
    const opts = options(st, evalFn).sort((a, b) => b.score - a.score);
    if (!opts.length) return evalFn(st);
    let best2 = -Infinity;
    for (const o of opts.slice(0, 3)) {
      const more = depth > 0 && PLAY_AGAIN.has(o.rank) && o.next.winner === null && o.next.turn === p && o.next.players[p].hand.length > 0 && o.next.players[p].hand.length < HAND_SIZE;
      best2 = Math.max(best2, more ? follow(o.next, depth - 1) + 1 : o.score);
    }
    return best2;
  };
  const first = options(state, evalFn).sort((a, b) => b.score - a.score);
  let best = first[0], bestScore = -Infinity;
  first.forEach((o, i) => {
    const more = i < 6 && PLAY_AGAIN.has(o.rank) && o.next.winner === null && o.next.turn === p && o.next.players[p].hand.length > 0 && o.next.players[p].hand.length < HAND_SIZE;
    const score = more ? follow(o.next, 1) + 1 : o.score;
    if (score > bestScore) {
      bestScore = score;
      best = o;
    }
  });
  return { cardId: best.cardId, move: best.move };
}
export {
  DEFAULT_RULES,
  HAND_SIZE,
  HOME_ENTRANCE_OFFSET,
  HOME_LEN,
  PEN_EXIT_OFFSET,
  PLAY_AGAIN,
  SEATS,
  SEATS_FOR,
  SECTION,
  TRACK,
  applyMove,
  cardValue,
  chooseBotMove,
  cornerFlags,
  createGame,
  evaluate,
  ftIndex,
  genBackward,
  genForward,
  homeEntrance,
  isFT,
  legalMoves,
  mates,
  newDeck,
  occupant,
  penExit,
  priorityFastPeg,
  priorityFastRef,
  viewFor
};
