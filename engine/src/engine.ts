/**
 * Fast Track rules engine (individual play, six-sided board).
 *
 * Pure and serializable: the same code runs in the app (to show legal moves)
 * and on the server (as the authority). No team rules yet.
 *
 * Board model
 *   Main track: 84 spaces, 14 per seat section. For seat s the section starts at s*14.
 *     offset 0      fast-track corner of seat s (the "own colour" fast-track space)
 *     offset 1-4    outward along the arm
 *     offset 5-9    across the outer end of the arm
 *     offset 7      home entrance (home row runs inward from here)
 *     offset 9      holding-pen exit
 *     offset 10-13  back inward to the next seat's fast-track corner
 *   Travel is clockwise = increasing index.
 */

export const SEATS = 6;
export const SECTION = 14;
export const TRACK = SEATS * SECTION; // 84
export const HOME_LEN = 4;
export const HAND_SIZE = 5;
export const HOME_ENTRANCE_OFFSET = 7;
export const PEN_EXIT_OFFSET = 9;

export type Rank = 'A' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | 'J' | 'Q' | 'K' | 'JK';
export type Suit = 'S' | 'H' | 'D' | 'C' | null;
export interface Card { id: number; rank: Rank; suit: Suit }

export type Zone = 'pen' | 'main' | 'home' | 'bull';
/** idx: pen = slot, main = 0..83, home = 0..3 (0 is next to the entrance), bull = 0 */
/**
 * fast:   the peg has travelled along the fast track and is committed to it.
 * landed: the peg has just stopped on a fast-track corner. It counts as on the fast track
 *         (it must be moved first) but may still either circle or carry on around the main track.
 */
export interface Peg { zone: Zone; idx: number; fast: boolean; landed?: boolean }
export interface PegRef { p: number; g: number }
export interface Pos { zone: Zone; idx: number; seat?: number }

export interface Player {
  seat: number;
  name: string;
  bot: boolean;
  deck: Card[];
  hand: Card[];
  discard: Card[];
  pegs: Peg[];
}

export interface Rules {
  /** true: a Jack swaps one of your pegs with an opponent's. false: it may swap any two pegs of different colours. */
  jackSwapNeedsOwnPeg: boolean;
  /** true: a peg that stops exactly on a fast-track corner must be moved before any other peg. */
  cornerIsFastTrack: boolean;
  /** true: a Joker may also move a peg one space backward. */
  jokerBackOne: boolean;
}
export const DEFAULT_RULES: Rules = { jackSwapNeedsOwnPeg: true, cornerIsFastTrack: true, jokerBackOne: false };
export type TeamMode = 'pairs' | 'triples' | null;
export type BotLevel = 'easy' | 'medium' | 'hard';

export interface GameState {
  rules: Rules;
  /** Team number of each player, or null when everyone plays alone. */
  teams: number[] | null;
  players: Player[];
  turn: number;
  winner: number | null;
  /** Everyone on the winning side (one player, or a whole team). */
  winners: number[];
  /** true: each person plays two colours; the two are partners and each has its own hand. */
  double?: boolean;
  /** Which of the theme's six colours each player uses. Display only. */
  colors?: number[];
  /** How well the computer players play. */
  botLevel?: BotLevel;
  rng: number;
  cuts: { p: number; card: Card }[];
  moveCount: number;
}

export interface Part { p: number; g: number; to: Peg; path: Pos[]; bump: PegRef | null }
export type Move =
  | { key: string; type: 'move'; dir: 'fwd' | 'back'; parts: Part[] }
  | { key: string; type: 'exit'; p: number; g: number; to: Peg; path: Pos[]; bump: PegRef | null }
  | { key: string; type: 'bullExit'; p: number; g: number; to: Peg; path: Pos[]; bump: PegRef | null }
  | { key: string; type: 'swap'; a: PegRef; b: PegRef }
  | { key: string; type: 'penalty'; p: number; g: number }
  | { key: string; type: 'none' };

export const PLAY_AGAIN: ReadonlySet<Rank> = new Set<Rank>(['A', 'JK', 'K', 'Q', 'J', '6']);
export const SEATS_FOR: Record<number, number[]> = {
  2: [0, 3], 3: [0, 2, 4], 4: [0, 1, 3, 4], 5: [0, 1, 2, 3, 4], 6: [0, 1, 2, 3, 4, 5],
};

export const ftIndex = (seat: number) => ((seat % SEATS) + SEATS) % SEATS * SECTION;
export const homeEntrance = (seat: number) => seat * SECTION + HOME_ENTRANCE_OFFSET;
export const penExit = (seat: number) => seat * SECTION + PEN_EXIT_OFFSET;
export const isFT = (idx: number) => idx % SECTION === 0;
const wrap = (i: number) => ((i % TRACK) + TRACK) % TRACK;

export function cardValue(rank: Rank): number {
  switch (rank) {
    case 'A': case 'JK': case 'J': case 'Q': case 'K': return 1;
    default: return parseInt(rank, 10);
  }
}

// ---------- random ----------
function rand(state: { rng: number }): number {
  let t = (state.rng = (state.rng + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function shuffle<T>(state: { rng: number }, a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand(state) * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function newDeck(): Card[] {
  const ranks: Rank[] = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  const suits: Suit[] = ['S', 'H', 'D', 'C'];
  const d: Card[] = [];
  let id = 0;
  for (const s of suits) for (const r of ranks) d.push({ id: id++, rank: r, suit: s });
  d.push({ id: id++, rank: 'JK', suit: null }, { id: id++, rank: 'JK', suit: null });
  return d;
}

const CUT_ORDER: Rank[] = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', 'JK'];

export interface NewGameOptions {
  players: { name: string; bot?: boolean }[];
  seed?: number;
  rules?: Partial<Rules>;
  /** 'pairs': 4 or 6 players in teams of two (partners sit opposite). 'triples': 6 players in two teams of three. */
  teams?: TeamMode;
  /** Each person plays two colours: list every person twice (all first colours, then all second colours). Needs 4 or 6 entries. */
  double?: boolean;
  colors?: number[];
  botLevel?: BotLevel;
}

export function createGame(opts: NewGameOptions): GameState {
  const n = opts.players.length;
  const seats = SEATS_FOR[n];
  if (!seats) throw new Error('Fast Track needs 2 to 6 players');
  const double = opts.double === true && (n === 4 || n === 6);
  const cols = opts.colors;
  const colorsOk = Array.isArray(cols) && cols.length === n && new Set(cols).size === n && cols.every((c) => Number.isInteger(c) && c >= 0 && c < SEATS);
  const state: GameState = {
    rules: { ...DEFAULT_RULES, ...(opts.rules || {}) },
    ...(double ? { double: true } : {}), ...(colorsOk ? { colors: [...cols!] } : {}),
    ...(opts.botLevel === 'easy' || opts.botLevel === 'hard' ? { botLevel: opts.botLevel } : {}),
    teams: double || (opts.teams === 'pairs' && (n === 4 || n === 6)) ? Array.from({ length: n }, (_, i) => i % (n / 2))
      : opts.teams === 'triples' && n === 6 ? Array.from({ length: n }, (_, i) => i % 2) : null,
    players: [], turn: 0, winner: null, winners: [],
    rng: (opts.seed ?? Math.floor(Math.random() * 2 ** 31)) | 0,
    cuts: [], moveCount: 0,
  };
  opts.players.forEach((pl, i) => {
    const deck = shuffle(state, newDeck());
    state.players.push({
      seat: seats[i], name: pl.name, bot: !!pl.bot, deck, hand: [], discard: [],
      pegs: [0, 1, 2, 3].map((s) => ({ zone: 'pen' as Zone, idx: s, fast: false })),
    });
  });
  // Two colours each: a person has ONE deck and ONE hand of five, used for whichever of their colours is on turn.
  // Both of their seats carry the same cards; shareCards() keeps the two copies identical after every change.
  if (double) for (let i = n / 2; i < n; i++) state.players[i].deck = clone(state.players[i - n / 2].deck);
  // Cut for first turn: highest card starts, tied players cut again.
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
  for (let p = 0; p < (double ? n / 2 : n); p++) { drawTo(state, p, HAND_SIZE); shareCards(state, p); }
  return state;
}

/** Two colours each: copy seat p's deck, hand and discard pile to the same person's other seat. */
function shareCards(state: GameState, p: number) {
  if (!state.double) return;
  const n = state.players.length, a = state.players[p], b = state.players[(p + n / 2) % n];
  b.deck = clone(a.deck); b.hand = clone(a.hand); b.discard = clone(a.discard);
}

function drawTo(state: GameState, p: number, size: number) {
  const pl = state.players[p];
  while (pl.hand.length < size) {
    if (pl.deck.length === 0) {
      if (pl.discard.length === 0) break;
      pl.deck = shuffle(state, pl.discard);
      pl.discard = [];
    }
    pl.hand.push(pl.deck.pop()!);
  }
}

// ---------- occupancy ----------
export function occupant(state: GameState, zone: Zone, idx: number, seat?: number): PegRef | null {
  for (let p = 0; p < state.players.length; p++) {
    const pl = state.players[p];
    if (zone === 'home' && pl.seat !== seat) continue;
    for (let g = 0; g < pl.pegs.length; g++) {
      const peg = pl.pegs[g];
      if (peg.zone === zone && peg.idx === idx) return { p, g };
    }
  }
  return null;
}

interface Dest { to: Peg; path: Pos[]; bump: PegRef | null }
interface Gen { dests: Dest[]; ownBlocked: boolean }

function landing(state: GameState, p: number, pos: Pos): { ok: boolean; bump: PegRef | null } {
  const occ = occupant(state, pos.zone, pos.idx, pos.seat);
  if (!occ) return { ok: true, bump: null };
  if (occ.p === p) return { ok: false, bump: null };
  return { ok: true, bump: occ };
}

/** Walk n spaces forward along one route. Returns the end position or why it failed. */
function walkForward(state: GameState, p: number, g: number, n: number, route: 'main' | 'fast'):
  { path: Pos[] | null; ownBlocked: boolean } {
  const pl = state.players[p];
  const seat = pl.seat;
  const peg = pl.pegs[g];
  let cur: Pos = { zone: peg.zone, idx: peg.idx, seat };
  const path: Pos[] = [];
  for (let k = 0; k < n; k++) {
    let next: Pos;
    if (cur.zone === 'home') {
      if (cur.idx + 1 >= HOME_LEN) return { path: null, ownBlocked: false };
      next = { zone: 'home', idx: cur.idx + 1, seat };
    } else if (route === 'fast' && isFT(cur.idx) && cur.idx !== ftIndex(seat)) {
      next = { zone: 'main', idx: wrap(cur.idx + SECTION) };
    } else if (cur.idx === homeEntrance(seat)) {
      next = { zone: 'home', idx: 0, seat };
    } else {
      next = { zone: 'main', idx: wrap(cur.idx + 1) };
    }
    const occ = occupant(state, next.zone, next.idx, next.seat);
    if (occ && occ.p === p) return { path: null, ownBlocked: true };
    path.push(next);
    cur = next;
  }
  return { path, ownBlocked: false };
}

/**
 * What a peg becomes when a move, a backward move or a Jack swap leaves it on a fast-track corner.
 *  - the first corner after its own pen exit (its entry corner): "landed". It must move first, and may
 *    either leave along the ordinary track or carry on from corner to corner.
 *  - its own colour's corner: "landed". It must move first and leaves toward home.
 *  - any other corner: committed to the fast track. It can only go corner to corner until its own colour.
 * With the house rule "a peg resting on a corner doesn't have to move first", nothing is marked.
 */
export function cornerFlags(state: GameState, seat: number, idx: number): { fast: boolean; landed?: boolean } {
  if (!isFT(idx) || state.rules.cornerIsFastTrack === false) return { fast: false };
  if (idx === ftIndex(seat) || idx === ftIndex(seat + 1)) return { fast: false, landed: true };
  return { fast: true };
}

/** All places peg g of player p can reach moving exactly n forward. */
export function genForward(state: GameState, p: number, g: number, n: number): Gen {
  const pl = state.players[p];
  const peg = pl.pegs[g];
  const out: Gen = { dests: [], ownBlocked: false };
  if (peg.zone === 'pen' || peg.zone === 'bull') return out;
  const atFT = peg.zone === 'main' && isFT(peg.idx);
  const atOwnFT = atFT && peg.idx === ftIndex(pl.seat);
  const routes: ('main' | 'fast')[] = [];
  if (peg.zone === 'home' || !atFT || atOwnFT) routes.push('main');
  else if (peg.fast) routes.push('fast');
  else routes.push('main', 'fast');

  for (const route of routes) {
    const w = walkForward(state, p, g, n, route);
    if (w.ownBlocked) out.ownBlocked = true;
    if (w.path) {
      const end = w.path[w.path.length - 1];
      const hopped = route === 'fast' && end.zone === 'main' && isFT(end.idx);
      const land = landing(state, p, end);
      const flags = hopped ? { fast: true } : end.zone === 'main' ? cornerFlags(state, pl.seat, end.idx) : { fast: false };
      if (land.ok && !out.dests.some((d) => d.to.zone === end.zone && d.to.idx === end.idx)) out.dests.push({ to: { zone: end.zone, idx: end.idx, ...flags }, path: w.path, bump: land.bump });
    }
    // Bull's eye: from the main track, pass a fast-track space with exactly one step left.
    if (route === 'main' && peg.zone === 'main' && n >= 2) {
      const w2 = walkForward(state, p, g, n - 1, 'main');
      if (w2.path) {
        const end = w2.path[w2.path.length - 1];
        if (end.zone === 'main' && isFT(end.idx)) {
          const land = landing(state, p, { zone: 'bull', idx: 0 });
          if (land.ok) {
            out.dests.push({
              to: { zone: 'bull', idx: 0, fast: false },
              path: [...w2.path, { zone: 'bull', idx: 0 }], bump: land.bump,
            });
          }
        }
      }
    }
  }
  return out;
}

/** All places peg g of player p can reach moving exactly n backward. A peg never backs into the bull's eye. */
export function genBackward(state: GameState, p: number, g: number, n: number): Gen {
  const pl = state.players[p];
  const peg = pl.pegs[g];
  const out: Gen = { dests: [], ownBlocked: false };
  if (peg.zone !== 'main') return out;
  // A peg travelling the fast track can only back out from the corner nearest its pen.
  if (peg.fast && peg.idx !== ftIndex(pl.seat + 1)) return out;
  const path: Pos[] = [];
  let idx = peg.idx;
  let blockedAt = -1;
  for (let k = 0; k < n; k++) {
    idx = wrap(idx - 1);
    const occ = occupant(state, 'main', idx);
    if (occ && occ.p === p) { blockedAt = k; break; }
    path.push({ zone: 'main', idx });
  }
  if (blockedAt >= 0) out.ownBlocked = true;
  if (blockedAt < 0) {
    const end = path[path.length - 1];
    const land = landing(state, p, end);
    if (land.ok) out.dests.push({ to: { zone: 'main', idx: end.idx, ...cornerFlags(state, pl.seat, end.idx) }, path, bump: land.bump });
    // Bull's eye: backing past a corner with exactly one step left, the peg may step into the centre instead.
    if (n >= 2 && isFT(path[n - 2].idx)) {
      const bull = landing(state, p, { zone: 'bull', idx: 0 });
      if (bull.ok) out.dests.push({ to: { zone: 'bull', idx: 0, fast: false }, path: [...path.slice(0, n - 1), { zone: 'bull', idx: 0 }], bump: bull.bump });
    }
  } else if (n >= 2 && blockedAt === n - 1 && isFT(path[n - 2].idx)) {
    // The last space is blocked by its own colour, but the centre may still be open.
    const bull = landing(state, p, { zone: 'bull', idx: 0 });
    if (bull.ok) out.dests.push({ to: { zone: 'bull', idx: 0, fast: false }, path: [...path, { zone: 'bull', idx: 0 }], bump: bull.bump });
  }
  return out;
}

/** Players whose pegs the player on turn may move: themself, plus partners in a team game. */
export function mates(state: GameState, p: number): number[] {
  if (!state.teams) return [p];
  const out: number[] = [];
  state.teams.forEach((t, i) => { if (t === state.teams![p]) out.push(i); });
  return out;
}

function fastHops(state: GameState, p: number, g: number): number | null {
  const pl = state.players[p], peg = pl.pegs[g];
  if (peg.zone !== 'main' || (!peg.fast && !peg.landed)) return null;
  return (((ftIndex(pl.seat) - peg.idx) / SECTION) % SEATS + SEATS) % SEATS;
}

/** A player's own fast-track peg that must be moved first (nearest its exit), if any. */
export function priorityFastPeg(state: GameState, p: number): number | null {
  let best: number | null = null, bestHops = 99;
  for (let g = 0; g < 4; g++) { const h = fastHops(state, p, g); if (h !== null && h < bestHops) { bestHops = h; best = g; } }
  return best;
}

/** The fast-track peg the player on turn must move first. In a team game it may be a partner's. */
export function priorityFastRef(state: GameState, p: number): PegRef | null {
  let best: PegRef | null = null, bestHops = 99;
  for (const o of mates(state, p)) for (let g = 0; g < 4; g++) {
    const h = fastHops(state, o, g);
    if (h !== null && h < bestHops) { bestHops = h; best = { p: o, g }; }
  }
  return best;
}

function clone<T>(x: T): T { return JSON.parse(JSON.stringify(x)); }

function place(state: GameState, p: number, g: number, to: Peg, bump: PegRef | null) {
  if (bump) state.players[bump.p].pegs[bump.g] = { zone: 'pen', idx: bump.g, fast: false };
  state.players[p].pegs[g] = { zone: to.zone, idx: to.idx, fast: to.fast, ...(to.landed ? { landed: true } : {}) };
}

const posKey = (t: Peg) => `${t.zone}.${t.idx}`;

/** Every legal way for the player on turn to use this card. Never empty. */
export function legalMoves(state: GameState, cardId: number): Move[] {
  const p = state.turn;
  const pl = state.players[p];
  const card = pl.hand.find((c) => c.id === cardId);
  if (!card || state.winner !== null) return [];
  const rank = card.rank;
  const n = cardValue(rank);
  const team = mates(state, p);
  const P = priorityFastRef(state, p);
  const same = (a: PegRef, b: PegRef | null) => !!b && a.p === b.p && a.g === b.g;
  const all: PegRef[] = [];
  for (const o of team) for (let g = 0; g < 4; g++) all.push({ p: o, g });
  const cands = P ? [P] : all;
  // Keys name your own pegs by number; a partner's peg is "player.number".
  const ref = (r: PegRef) => (r.p === p ? `${r.g}` : `${r.p}.${r.g}`);
  let ownBlocked = false;
  const moves: Move[] = [];
  const single = (dir: 'fwd' | 'back', r: PegRef, d: Dest): Move => ({
    key: `m:${dir}:${ref(r)}>${posKey(d.to)}`, type: 'move', dir,
    parts: [{ p: r.p, g: r.g, to: d.to, path: d.path, bump: d.bump }],
  });
  const backward = (steps: number): Move[] => {
    const out: Move[] = [];
    for (const r of cands) {
      const gen = genBackward(state, r.p, r.g, steps);
      if (same(r, P) && gen.ownBlocked) ownBlocked = true;
      for (const d of gen.dests) out.push(single('back', r, d));
    }
    return out;
  };
  const dead = (): Move[] =>
    P && ownBlocked ? [{ key: `pen:${ref(P)}`, type: 'penalty', p: P.p, g: P.g }] : [{ key: 'none', type: 'none' }];

  if (rank === '4') {
    const back = backward(n);
    return back.length ? back : dead();
  }

  // Forward moves
  for (const r of cands) {
    const gen = genForward(state, r.p, r.g, n);
    if (same(r, P) && gen.ownBlocked) ownBlocked = true;
    for (const d of gen.dests) moves.push(single('fwd', r, d));
  }
  if (rank === '7') {
    for (const a of cands) {
      for (let first = 1; first <= 6; first++) {
        for (const dA of genForward(state, a.p, a.g, first).dests) {
          // The first part of a split may not be placed on the fast track.
          if (dA.to.zone === 'main' && isFT(dA.to.idx)) continue;
          const tmp = clone(state);
          place(tmp, a.p, a.g, dA.to, dA.bump);
          const P2 = priorityFastRef(tmp, p);
          for (const b of P2 ? [P2] : all) {
            if (same(b, a)) continue;
            for (const dB of genForward(tmp, b.p, b.g, 7 - first).dests) {
              moves.push({
                key: `m:fwd:${ref(a)}>${posKey(dA.to)}|${ref(b)}>${posKey(dB.to)}`, type: 'move', dir: 'fwd',
                parts: [
                  { p: a.p, g: a.g, to: dA.to, path: dA.path, bump: dA.bump },
                  { p: b.p, g: b.g, to: dB.to, path: dB.path, bump: dB.bump },
                ],
              });
            }
          }
        }
      }
    }
  }
  // House rule: a Joker may step one space backward instead.
  if (rank === 'JK' && state.rules.jokerBackOne === true) moves.push(...backward(1));

  // Alternative effects
  if (!P && (rank === 'A' || rank === 'JK' || rank === '6')) {
    for (const o of team) {
      const q = state.players[o], g = q.pegs.findIndex((x) => x.zone === 'pen');
      if (g < 0) continue;
      const to: Peg = { zone: 'main', idx: penExit(q.seat), fast: false };
      const land = landing(state, o, to);
      if (land.ok) moves.push({ key: o === p ? 'x' : `x:${o}`, type: 'exit', p: o, g, to, path: [{ zone: 'main', idx: to.idx }], bump: land.bump });
    }
  }
  if (!P && (rank === 'K' || rank === 'Q' || rank === 'J')) {
    for (const o of team) {
      const q = state.players[o], g = q.pegs.findIndex((x) => x.zone === 'bull');
      if (g < 0) continue;
      // A peg leaving the bull's eye lands on its own colour's corner, so it is on the fast track and must move next.
      const to: Peg = { zone: 'main', idx: ftIndex(q.seat), ...cornerFlags(state, q.seat, ftIndex(q.seat)) };
      const land = landing(state, o, to);
      if (land.ok) moves.push({ key: `b:${ref({ p: o, g })}`, type: 'bullExit', p: o, g, to, path: [{ zone: 'main', idx: to.idx }], bump: land.bump });
    }
  }
  if (rank === 'J') {
    const onBoard: PegRef[] = [];
    state.players.forEach((q, qi) => q.pegs.forEach((peg, gi) => {
      if (peg.zone === 'main' || peg.zone === 'bull') onBoard.push({ p: qi, g: gi });
    }));
    for (let i = 0; i < onBoard.length; i++) {
      for (let j = i + 1; j < onBoard.length; j++) {
        const a = onBoard[i], b = onBoard[j];
        if (a.p === b.p) continue;
        if (state.rules.jackSwapNeedsOwnPeg && !team.includes(a.p) && !team.includes(b.p)) continue;
        if (P && !same(a, P) && !same(b, P)) continue;
        moves.push({ key: `s:${a.p}.${a.g}-${b.p}.${b.g}`, type: 'swap', a, b });
      }
    }
  }
  if (moves.length) return moves;

  // A fast-track peg stopped by one of its own colour goes back to the pen.
  if (P && ownBlocked) return dead();
  // Otherwise, when nothing can go forward, a peg must go backward by the card's value.
  const back = backward(n);
  return back.length ? back : dead();
}

/** Play a card with one of its legal moves. Returns a new state; the input is not changed. */
export function applyMove(prev: GameState, cardId: number, moveKey: string): GameState {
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
    case 'move': for (const part of move.parts) place(state, part.p, part.g, part.to, part.bump); break;
    case 'exit': case 'bullExit': place(state, move.p, move.g, move.to, move.bump); break;
    case 'swap': {
      const A = state.players[move.a.p].pegs[move.a.g];
      const B = state.players[move.b.p].pegs[move.b.g];
      // A peg swapped onto a corner is on the fast track, just as if it had moved there.
      const a: Peg = { zone: B.zone, idx: B.idx, ...(B.zone === 'main' ? cornerFlags(state, state.players[move.a.p].seat, B.idx) : { fast: false }) };
      const b: Peg = { zone: A.zone, idx: A.idx, ...(A.zone === 'main' ? cornerFlags(state, state.players[move.b.p].seat, A.idx) : { fast: false }) };
      state.players[move.a.p].pegs[move.a.g] = a;
      state.players[move.b.p].pegs[move.b.g] = b;
      break;
    }
    case 'penalty': state.players[move.p].pegs[move.g] = { zone: 'pen', idx: move.g, fast: false }; break;
    case 'none': break;
  }

  // A side wins when every peg of every player on it is home.
  const side = mates(state, p);
  if (side.every((o) => state.players[o].pegs.every((x) => x.zone === 'home'))) { state.winner = p; state.winners = side; shareCards(state, p); return state; }
  if (PLAY_AGAIN.has(card.rank)) {
    if (pl.hand.length === 0) drawTo(state, p, HAND_SIZE);
  } else {
    drawTo(state, p, HAND_SIZE);
    state.turn = (p + 1) % state.players.length;
  }
  shareCards(state, p);
  return state;
}

/** What one player is allowed to see: other players' hands and all draw piles are hidden. */
export function viewFor(state: GameState, viewer: number) {
  return {
    ...clone({ rules: state.rules, teams: state.teams, double: !!state.double, colors: state.colors || null, botLevel: state.botLevel || 'medium', turn: state.turn, winner: state.winner, winners: state.winners, cuts: state.cuts, moveCount: state.moveCount }),
    players: state.players.map((pl, i) => ({
      seat: pl.seat, name: pl.name, bot: pl.bot, pegs: clone(pl.pegs),
      handCount: pl.hand.length, deckCount: pl.deck.length,
      lastDiscard: pl.discard.length ? pl.discard[pl.discard.length - 1] : null,
      hand: i === viewer || (state.double && mates(state, viewer).includes(i)) ? clone(pl.hand) : null,
    })),
  };
}

// ---------- bot ----------
function remaining(peg: Peg, seat: number): number {
  if (peg.zone === 'pen') return 95;
  if (peg.zone === 'home') return (HOME_LEN - 1 - peg.idx) * 0.3;
  if (peg.zone === 'bull') return 15;
  const d = wrap(homeEntrance(seat) - peg.idx);
  if (isFT(peg.idx) && peg.idx !== ftIndex(seat)) {
    const hops = (((ftIndex(seat) - peg.idx) / SECTION) % SEATS + SEATS) % SEATS;
    const viaFast = hops + HOME_ENTRANCE_OFFSET;
    return 4 + (peg.fast ? viaFast : Math.min(viaFast, d));
  }
  return 4 + d;
}

export function evaluate(state: GameState, p: number): number {
  if (state.winner !== null) return state.winners.includes(p) ? 10000 : -10000;
  const side = mates(state, p);
  let mine = 0, theirs = 0;
  state.players.forEach((pl, i) => {
    const sum = pl.pegs.reduce((s, peg) => s + remaining(peg, pl.seat), 0);
    if (side.includes(i)) mine += sum; else theirs += sum;
  });
  return -mine / side.length + (0.6 * theirs) / Math.max(1, state.players.length - side.length);
}

/** How exposed a side's pegs are: each opponent peg that could land on one of them with a single card. */
function danger(state: GameState, side: number[]): number {
  let total = 0;
  for (const i of side) {
    const pl = state.players[i];
    for (const peg of pl.pegs) {
      if (peg.zone !== 'main') continue;
      const stake = 95 - remaining(peg, pl.seat); // what a trip back to the pen would cost
      state.players.forEach((op, oi) => {
        if (side.includes(oi)) return;
        for (const q of op.pegs) {
          if (q.zone !== 'main') continue;
          const behind = wrap(peg.idx - q.idx);
          if ((behind >= 1 && behind <= 10 && behind !== 4) || wrap(q.idx - peg.idx) === 4) total += stake;
        }
      });
    }
  }
  return total;
}

/** The hard bot's view: its own progress, everyone else's, the leader in particular, and how exposed it is. */
function evaluateHard(state: GameState, p: number): number {
  if (state.winner !== null) return state.winners.includes(p) ? 10000 : -10000;
  const side = mates(state, p);
  const sums = new Map<number, number>(); // remaining distance per opposing side
  let mine = 0, theirs = 0;
  state.players.forEach((pl, i) => {
    const sum = pl.pegs.reduce((a, peg) => a + remaining(peg, pl.seat), 0);
    if (side.includes(i)) { mine += sum; return; }
    theirs += sum;
    const key = state.teams ? state.teams[i] : i;
    sums.set(key, (sums.get(key) || 0) + sum);
  });
  const others = Math.max(1, state.players.length - side.length);
  const leader = Math.min(...sums.values()); // the opponent closest to winning
  return -mine / side.length + (0.75 * theirs) / others + (0.35 * leader) / side.length - (0.045 * danger(state, side)) / side.length;
}

const opensPenRank = (r: Rank) => r === 'A' || r === 'JK' || r === '6';

/**
 * The card and move a computer player makes.
 *   easy:   thinks only about moving its own pegs, plays loosely, and avoids bumping people
 *   medium: picks the move that leaves it best placed right now
 *   hard:   also plans through "play again" cards, keeps its pegs out of reach, and goes after the leader
 */
export function chooseBotMove(state: GameState, level?: BotLevel): { cardId: number; move: Move } {
  const lvl: BotLevel = level || state.botLevel || 'medium';
  const p = state.turn;
  const pl = state.players[p];
  const penCount = pl.pegs.filter((x) => x.zone === 'pen').length;
  const side = mates(state, p);

  type Option = { cardId: number; rank: Rank; move: Move; next: GameState; score: number };
  const options = (st: GameState, evalFn: (s: GameState) => number): Option[] => {
    const out: Option[] = [];
    const seen = new Set<Rank>();
    const pens = st.players[p].pegs.filter((x) => x.zone === 'pen').length;
    for (const card of st.players[p].hand) {
      if (seen.has(card.rank)) continue;
      seen.add(card.rank);
      for (const move of legalMoves(st, card.id)) {
        const next = applyMove(st, card.id, move.key);
        let score = evalFn(next);
        if (PLAY_AGAIN.has(card.rank)) score += 1;
        if (opensPenRank(card.rank) && move.type !== 'exit' && pens > 0) score -= 6; // keep the cards that open the pen
        if (move.type === 'none') score -= opensPenRank(card.rank) ? 8 : 0.5;
        out.push({ cardId: card.id, rank: card.rank, move, next, score });
      }
    }
    return out;
  };

  if (lvl === 'easy') {
    // Plays whichever card comes to hand and moves almost at random. It likes getting a peg out, and it avoids bumping.
    let best: { cardId: number; move: Move } | null = null, bestScore = -Infinity;
    const seen = new Set<Rank>();
    for (const card of pl.hand) {
      if (seen.has(card.rank)) continue;
      seen.add(card.rank);
      const liking = Math.random() * 60; // how much it fancies this card today
      for (const move of legalMoves(state, card.id)) {
        const bumps = move.type === 'move' ? move.parts.some((x) => x.bump) : move.type === 'exit' || move.type === 'bullExit' ? !!move.bump : false;
        const intoHome = move.type === 'move' && move.parts.some((x) => x.to.zone === 'home');
        const score = liking + Math.random() * 60 + (move.type === 'exit' ? 35 : 0) + (intoHome ? 25 : 0) - (bumps ? 45 : 0) - (move.type === 'swap' ? 40 : 0) - (move.type === 'none' || move.type === 'penalty' ? 70 : 0);
        if (score > bestScore) { bestScore = score; best = { cardId: card.id, move }; }
      }
    }
    return best!;
  }

  if (lvl === 'medium') {
    const opts = options(state, (s) => evaluate(s, p));
    let best = opts[0];
    for (const o of opts) if (o.score > best.score) best = o;
    return { cardId: best.cardId, move: best.move };
  }

  // hard: look ahead through its own "play again" cards (the cards it will still hold are known)
  const evalFn = (s: GameState) => evaluateHard(s, p);
  const follow = (st: GameState, depth: number): number => {
    const opts = options(st, evalFn).sort((a, b) => b.score - a.score);
    if (!opts.length) return evalFn(st);
    let best = -Infinity;
    for (const o of opts.slice(0, 3)) {
      const more = depth > 0 && PLAY_AGAIN.has(o.rank) && o.next.winner === null && o.next.turn === p && o.next.players[p].hand.length > 0 && o.next.players[p].hand.length < HAND_SIZE;
      best = Math.max(best, more ? follow(o.next, depth - 1) + 1 : o.score);
    }
    return best;
  };
  const first = options(state, evalFn).sort((a, b) => b.score - a.score);
  let best = first[0], bestScore = -Infinity;
  first.forEach((o, i) => {
    const more = i < 6 && PLAY_AGAIN.has(o.rank) && o.next.winner === null && o.next.turn === p && o.next.players[p].hand.length > 0 && o.next.players[p].hand.length < HAND_SIZE;
    const score = more ? follow(o.next, 1) + 1 : o.score;
    if (score > bestScore) { bestScore = score; best = o; }
  });
  return { cardId: best.cardId, move: best.move };
}
