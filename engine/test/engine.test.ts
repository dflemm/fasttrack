import * as FT from '../src/engine';

let passed = 0, failed = 0;
function ok(cond: any, name: string) {
  if (cond) passed++; else { failed++; console.log('FAIL', name); }
}
function eq(a: any, b: any, name: string) {
  ok(JSON.stringify(a) === JSON.stringify(b), `${name}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`);
}

/** A 2-player game (seats 0 and 3) with player 0 on turn holding the given ranks. */
function setup(ranks: FT.Rank[], pegs0: Partial<FT.Peg>[] = [], pegs1: Partial<FT.Peg>[] = []) {
  const s = FT.createGame({ players: [{ name: 'a' }, { name: 'b' }], seed: 7 });
  s.turn = 0;
  const pl = s.players[0];
  const all = [...pl.hand, ...pl.deck];
  pl.hand = ranks.map((r) => { const i = all.findIndex((c) => c.rank === r); return all.splice(i, 1)[0]; });
  pl.deck = all;
  pegs0.forEach((x, i) => (s.players[0].pegs[i] = { zone: 'pen', idx: i, fast: false, ...x } as FT.Peg));
  pegs1.forEach((x, i) => (s.players[1].pegs[i] = { zone: 'pen', idx: i, fast: false, ...x } as FT.Peg));
  return s;
}
const card = (s: FT.GameState, r: FT.Rank) => s.players[s.turn].hand.find((c) => c.rank === r)!.id;
const keys = (s: FT.GameState, r: FT.Rank) => FT.legalMoves(s, card(s, r)).map((m) => m.key).sort();
const E0 = FT.homeEntrance(0), X0 = FT.penExit(0);

// --- setup
{
  const s = FT.createGame({ players: [{ name: 'a' }, { name: 'b' }, { name: 'c' }], seed: 1 });
  eq(s.players.map((p) => p.seat), [0, 2, 4], 'three players sit on alternate arms');
  ok(s.players.every((p) => p.hand.length === 5 && p.deck.length === 49), 'five cards each from a 54-card deck');
}
// --- the deck: a full 54 cards each, reshuffled from the discard pile when the draw pile runs out
{
  const d = FT.newDeck();
  eq([d.length, d.filter((c) => c.rank === 'JK').length, new Set(d.map((c) => c.rank + (c.suit || c.id))).size], [54, 2, 54], 'a deck is 52 cards plus two jokers, no duplicates');
  let g = FT.createGame({ players: [{ name: 'a', bot: true }, { name: 'b', bot: true }, { name: 'c', bot: true }], seed: 5 });
  let bad = '', reshuffles = 0, played = 0;
  for (let k = 0; k < 900 && g.winner === null && !bad; k++) {
    const before = g.players.map((p) => p.deck.length), turn = g.turn;
    const c = FT.chooseBotMove(g, 'easy'); g = FT.applyMove(g, c.cardId, c.move.key); played++;
    g.players.forEach((p, i) => {
      const all = [...p.hand, ...p.deck, ...p.discard].map((x) => x.id);
      if (all.length !== 54 || new Set(all).size !== 54) bad = `player ${i}: ${all.length} cards, ${new Set(all).size} different`;
      if (p.hand.length > 5) bad = `player ${i} holds ${p.hand.length} cards`;
      if (i === turn && p.deck.length > before[i]) { reshuffles++; if (p.discard.length !== 0) bad = 'discard pile not emptied by a reshuffle'; }
    });
  }
  eq(bad, '', `every player keeps exactly one full deck through ${played} cards`);
  // Run a draw pile down on purpose: put all but one of its cards on the discard pile, then finish a turn.
  let h = FT.createGame({ players: [{ name: 'a', bot: true }, { name: 'b', bot: true }], seed: 9 });
  const t0 = h.turn, me = h.players[t0];
  me.discard.push(...me.deck.splice(1)); // 1 card left to draw, 48 discarded
  let guard = 0;
  // The last card is drawn at the end of this turn; the reshuffle happens the next time this player needs a card.
  while (h.players[t0].discard.length >= 48 && h.winner === null && guard++ < 80) { const c = FT.chooseBotMove(h, 'easy'); h = FT.applyMove(h, c.cardId, c.move.key); }
  const after = h.players[t0], total = [...after.hand, ...after.deck, ...after.discard].map((x) => x.id);
  ok(after.hand.length === 5 && after.deck.length > 40 && after.discard.length === 0, `when the draw pile runs out the discard pile is shuffled into a new one (hand ${after.hand.length}, draw ${after.deck.length}, discard ${after.discard.length})`);
  eq([total.length, new Set(total).size], [54, 54], 'and the deck is still the same full 54 cards afterwards');
}
// --- leaving the pen
{
  const s = setup(['A', '6', 'JK', 'K', '5']);
  eq(keys(s, 'A'), ['x'], 'ace leaves the pen');
  eq(keys(s, '6'), ['x'], 'six leaves the pen');
  eq(keys(s, 'JK'), ['x'], 'joker leaves the pen');
  eq(keys(s, 'K'), ['none'], 'king cannot leave the pen');
  eq(keys(s, '5'), ['none'], 'five has no effect with nothing in play');
  const t = FT.applyMove(s, card(s, '6'), 'x');
  eq(t.players[0].pegs[0], { zone: 'main', idx: X0, fast: false }, 'six goes only to the exit space');
  eq(t.turn, 0, 'six plays again');
  eq(t.players[0].hand.length, 4, 'no draw after a play-again card');
  const u = FT.applyMove(s, card(s, '5'), 'none');
  eq(u.turn, 1, 'turn passes after an ordinary card');
  eq(u.players[0].hand.length, 5, 'hand refilled to five');
}
// --- all five are play-again cards: fresh hand of five
{
  let s = setup(['K', 'K', 'Q', 'Q', 'J']);
  for (let i = 0; i < 5; i++) s = FT.applyMove(s, s.players[0].hand[0].id, 'none');
  eq([s.turn, s.players[0].hand.length], [0, 5], 'new hand of five after five play-again cards');
}
// --- backward four, then straight into home
{
  let s = setup(['4', '5', '2', '3', '8'], [{ zone: 'main', idx: X0 }]);
  eq(keys(s, '4'), [`m:back:0>main.${X0 - 4}`], 'four moves backward');
  s = FT.applyMove(s, card(s, '4'), `m:back:0>main.${X0 - 4}`);
  s.turn = 0;
  eq(keys(s, '5'), ['m:fwd:0>home.2'], 'after backing past the entrance, exact count enters home');
  eq(keys(s, '8'), ['m:back:0>main.81'], 'card too big for home forces a backward move');
}
// --- home row: exact count, no hopping, safe
{
  const s = setup(['2', '3', 'J', '9', '10'], [{ zone: 'home', idx: 0 }, { zone: 'home', idx: 2 }]);
  eq(keys(s, '2'), ['none'], 'cannot hop own peg inside home');
  eq(keys(s, '3'), ['none'], 'cannot overshoot home');
  ok(!keys(s, 'J').some((k) => k.startsWith('s:')), 'home pegs cannot be swapped');
}
// --- own pegs block, opponents get bumped
{
  const s = setup(['2', '3', '5', '9', '10'], [{ zone: 'main', idx: 20 }, { zone: 'main', idx: 22 }], [{ zone: 'main', idx: 25 }]);
  ok(!keys(s, '2').includes('m:fwd:0>main.22'), 'cannot land on own peg');
  ok(!keys(s, '3').includes('m:fwd:0>main.23'), 'cannot hop own peg');
  ok(!keys(s, '5').includes('m:fwd:0>main.25') && keys(s, '5').includes('m:fwd:1>main.27'), 'blocked peg cannot use the card but another can');
}
{
  const s = setup(['3', '5', '2', '9', '10'], [{ zone: 'main', idx: 22 }], [{ zone: 'main', idx: 25 }]);
  const t = FT.applyMove(s, card(s, '3'), 'm:fwd:0>main.25');
  eq(t.players[1].pegs[0], { zone: 'pen', idx: 0, fast: false }, 'landing on an opponent sends it to its pen');
}
// --- fast track
{
  // Seat 0 peg sits on seat 2's corner (idx 28), just landed.
  let s = setup(['2', '3', '5', '9', '10'], [{ zone: 'main', idx: 28, landed: true }, { zone: 'main', idx: 40 }]);
  eq(keys(s, '2'), ['m:fwd:0>main.30', 'm:fwd:0>main.56'], 'a just-landed peg must move first, and may circle or stay on the main track');
  eq(FT.applyMove(s, card(s, '2'), 'm:fwd:0>main.30').players[0].pegs[0], { zone: 'main', idx: 30, fast: false }, 'carrying on around the main track leaves the fast track');
  s = FT.applyMove(s, card(s, '2'), 'm:fwd:0>main.56');
  eq(s.players[0].pegs[0], { zone: 'main', idx: 56, fast: true }, 'two hops around the fast track');
  s.turn = 0;
  eq(keys(s, '3'), ['m:fwd:0>main.1'], 'must move the fast-track peg first; it leaves at its own corner');
  eq(keys(s, '9'), ['m:fwd:0>main.' + E0], 'own corner then seven to the home entrance');
  eq(keys(s, '10'), ['m:fwd:0>home.0'], 'fast track straight into home');
  eq(keys(s, '5'), ['m:fwd:0>main.3'], 'cannot stay on the fast track past its own corner');
}
{
  // Blocked by own colour on the fast track: back to the pen.
  const s = setup(['2', '3', '4', '9', '10'], [{ zone: 'main', idx: 56, fast: true }, { zone: 'main', idx: 70 }]);
  eq(keys(s, '2'), ['pen:0'], 'fast-track peg that would hop its own colour returns to the pen');
  eq(keys(s, '4'), ['none'], 'fast-track peg can only back out from the corner nearest its pen');
  const t = FT.applyMove(s, card(s, '2'), 'pen:0');
  eq(t.players[0].pegs[0].zone, 'pen', 'penalty applied');
}
{
  const s = setup(['4', '3', '5', '9', '10'], [{ zone: 'main', idx: 14, fast: true }]);
  eq(keys(s, '4'), ['m:back:0>main.10'], 'backs out from the corner nearest its pen');
}
{
  // A peg riding the fast track freezes everything else: no leaving the pen, no other peg, no bull's-eye exit.
  const s = setup(['A', '6', 'JK', 'K', '7'], [{ zone: 'main', idx: 56, fast: true }, { zone: 'pen', idx: 1 }, { zone: 'bull', idx: 0 }, { zone: 'main', idx: 40 }], [{ zone: 'main', idx: 80 }]);
  eq(keys(s, 'A'), ['m:fwd:0>main.70'], 'ace cannot leave the pen or move another peg while a peg rides the fast track');
  eq(keys(s, 'JK'), ['m:fwd:0>main.70'], 'joker cannot leave the pen while a peg rides the fast track');
  eq(keys(s, '6'), ['m:fwd:0>main.4'], 'six cannot leave the pen while a peg rides the fast track');
  eq(keys(s, 'K'), ['m:fwd:0>main.70'], 'king cannot leave the bull\'s eye while a peg rides the fast track');
  const k7 = keys(s, '7');
  ok(k7.length > 0 && k7.every((k) => k.startsWith('m:fwd:0>')), 'seven must start with the fast-track peg');
  ok(k7.includes('m:fwd:0>main.5') && k7.includes('m:fwd:0>main.1|3>main.44'), 'seven can finish on another peg once the fast-track peg has left');
  const s2 = setup(['J', '4', '2', '9', '10'], [{ zone: 'main', idx: 56, fast: true }, { zone: 'pen', idx: 1 }, { zone: 'bull', idx: 0 }, { zone: 'main', idx: 40 }], [{ zone: 'main', idx: 80 }]);
  const kj = keys(s2, 'J');
  ok(kj.includes('m:fwd:0>main.70') && kj.every((k) => k === 'm:fwd:0>main.70' || k === 's:0.0-1.0'), 'jack may only move or swap the fast-track peg');
  eq(keys(s2, '4'), ['none'], 'four cannot back up another peg while a peg rides the fast track');
  eq(keys(s2, '2'), ['m:fwd:0>main.0'], 'number cards move only the fast-track peg');
  // Still frozen while it sits on its own corner waiting to leave the fast track.
  const s3 = setup(['A', '6', '2', '9', '10'], [{ zone: 'main', idx: 0, fast: true }, { zone: 'pen', idx: 1 }, { zone: 'main', idx: 40 }]);
  eq([keys(s3, 'A'), keys(s3, '6'), keys(s3, '2')], [['m:fwd:0>main.1'], ['m:fwd:0>main.6'], ['m:fwd:0>main.2']], 'frozen until the peg steps off its own corner');
  // Two pegs riding: the one nearest its exit goes first.
  const s4 = setup(['2', 'A', '3', '9', '10'], [{ zone: 'main', idx: 28, fast: true }, { zone: 'main', idx: 56, fast: true }]);
  eq(keys(s4, 'A'), ['m:fwd:1>main.70'], 'with two on the fast track, the one nearest its exit moves first');
}
{
  // Out of the pen, then exactly five to the corner: that peg is now on the fast track.
  let s = setup(['5', 'A', '6', '4', '3'], [{ zone: 'main', idx: X0 }, { zone: 'pen', idx: 1 }, { zone: 'main', idx: 40 }]);
  s = FT.applyMove(s, card(s, '5'), 'm:fwd:0>main.14');
  eq(s.players[0].pegs[0], { zone: 'main', idx: 14, fast: false, landed: true }, 'landing exactly on a corner puts the peg on the fast track');
  s.turn = 0;
  eq(keys(s, 'A'), ['m:fwd:0>main.15', 'm:fwd:0>main.28'], 'a just-landed peg blocks leaving the pen with an ace');
  eq(keys(s, '6'), ['m:fwd:0>main.1', 'm:fwd:0>main.20'], 'a just-landed peg blocks leaving the pen with a six');
  eq(keys(s, '3'), ['m:fwd:0>main.17', 'm:fwd:0>main.56'], 'a just-landed peg blocks moving another peg');
  eq(keys(s, '4'), ['m:back:0>main.10'], 'a just-landed peg can back out the way it came');
  const t = FT.applyMove(s, card(s, '3'), 'm:fwd:0>main.17'); t.turn = 0;
  ok(keys(t, 'A').includes('x') && keys(t, 'A').includes('m:fwd:2>main.41'), 'once it moves off the corner, other pegs and the pen are free again');
}
{
  // Backing onto a corner counts too, and so does leaving the bull's eye.
  let s = setup(['4', 'A', '2', '9', '10'], [{ zone: 'main', idx: 18 }, { zone: 'pen', idx: 1 }]);
  s = FT.applyMove(s, card(s, '4'), 'm:back:0>main.14'); s.turn = 0;
  eq(keys(s, 'A'), ['m:fwd:0>main.15', 'm:fwd:0>main.28'], 'backing onto a corner also counts as on the fast track');
  let b = setup(['K', 'A', '2', '9', '10'], [{ zone: 'bull', idx: 0 }, { zone: 'pen', idx: 1 }]);
  b = FT.applyMove(b, card(b, 'K'), 'b:0');
  eq(keys(b, 'A'), ['m:fwd:0>main.1'], 'a peg that left the bull\'s eye must move before the others');
}
// --- bull's eye
{
  let s = setup(['6', '5', 'K', '2', 'A'], [{ zone: 'main', idx: X0 }]);
  ok(keys(s, '6').includes('m:fwd:0>bull.0'), 'overshoot a fast-track corner by one to reach the bull\'s eye');
  ok(keys(s, '5').includes('m:fwd:0>main.14'), 'exact count lands on the corner');
  s = FT.applyMove(s, card(s, '6'), 'm:fwd:0>bull.0');
  eq(keys(s, '2'), ['none'], 'number cards cannot leave the bull\'s eye');
  eq(keys(s, 'A'), ['x'], 'ace cannot leave the bull\'s eye');
  eq(keys(s, 'K'), ['b:0'], 'king leaves the bull\'s eye');
  s = FT.applyMove(s, card(s, 'K'), 'b:0');
  eq(s.players[0].pegs[0], { zone: 'main', idx: 0, fast: false, landed: true }, 'bull\'s eye exits to own corner');
}
{
  const s = setup(['A', '2', '3', '9', '10'], [{ zone: 'main', idx: 14 }]);
  ok(!keys(s, 'A').includes('m:fwd:0>bull.0'), 'a move of one cannot go from a corner to the bull\'s eye');
}
// --- seven
{
  const s = setup(['7', '2', '3', '9', '10'], [{ zone: 'main', idx: 30 }, { zone: 'main', idx: 40 }]);
  const k = keys(s, '7');
  ok(k.includes('m:fwd:0>main.37') && k.includes('m:fwd:0>main.33|1>main.44'), 'seven moves one peg or splits between two');
  ok(k.includes('m:fwd:1>main.41|0>main.36'), 'split works in either order');
  ok(!k.some((x) => x.startsWith('m:fwd:1>main.42|')), 'first part of a split cannot stop on the fast track');
  ok(k.includes('m:fwd:0>main.35|1>main.42'), 'second part of a split can stop on the fast track');
}
{
  const s = setup(['7', '2', '3', '9', '10'], [{ zone: 'home', idx: 2 }, { zone: 'main', idx: 30 }, { zone: 'home', idx: 3 }]);
  eq(keys(s, '7'), ['m:fwd:1>main.37'], 'no split available when the other peg cannot move');
}
// --- jack
{
  const s = setup(['J', '2', '3', '9', '10'], [{ zone: 'main', idx: 30 }], [{ zone: 'main', idx: 80 }, { zone: 'bull', idx: 0 }]);
  const k = keys(s, 'J');
  ok(k.includes('m:fwd:0>main.31') && k.includes('s:0.0-1.0') && k.includes('s:0.0-1.1'), 'jack moves one or swaps, including with the bull\'s eye');
  const t = FT.applyMove(s, card(s, 'J'), 's:0.0-1.1');
  eq([t.players[0].pegs[0].zone, t.players[1].pegs[1].idx, t.turn], ['bull', 30, 0], 'swap exchanges places and plays again');
}
{
  const s = setup(['J', '2', '3', '9', '10'], [], [{ zone: 'main', idx: 80 }]);
  const t = FT.createGame({ players: [{ name: 'a' }, { name: 'b' }, { name: 'c' }], seed: 3 });
  eq(keys(s, 'J'), ['none'], 'jack cannot swap when none of your pegs are on the track');
  t.turn = 0; t.players[1].pegs[0] = { zone: 'main', idx: 40, fast: false }; t.players[2].pegs[0] = { zone: 'main', idx: 60, fast: false };
  const j = [...t.players[0].hand, ...t.players[0].deck].find((c) => c.rank === 'J')!;
  t.players[0].deck = t.players[0].deck.filter((c) => c.id !== j.id); t.players[0].hand = [j, ...t.players[0].hand.filter((c) => c.id !== j.id)].slice(0, 5);
  ok(!FT.legalMoves(t, j.id).some((m) => m.type === 'swap'), 'jack cannot swap two opponents by default');
  t.rules.jackSwapNeedsOwnPeg = false;
  ok(FT.legalMoves(t, j.id).some((m) => m.key === 's:1.0-2.0'), 'optional rule: jack may swap two opponents');
}
// --- house rules
{
  const s = setup(['JK', '5', '2', '9', '10'], [{ zone: 'main', idx: 20 }, { zone: 'main', idx: X0 }]);
  ok(!keys(s, 'JK').some((k) => k.startsWith('m:back')), 'joker cannot go backward by default');
  s.rules.jokerBackOne = true;
  ok(keys(s, 'JK').includes('m:back:0>main.19') && keys(s, 'JK').includes('m:fwd:0>main.21'), 'house rule: joker may step back one');
  s.rules.cornerIsFastTrack = false;
  const t = FT.applyMove(s, card(s, '5'), 'm:fwd:1>main.14'); t.turn = 0;
  ok(!t.players[0].pegs[1].landed && keys(t, '2').includes('m:fwd:0>main.22'), 'house rule: a peg resting on a corner does not freeze the others');
  ok(keys(t, '2').includes('m:fwd:1>main.42'), 'and it can still take the fast track');
}
// --- teams
function teamSetup(ranks: FT.Rank[]) {
  const s = FT.createGame({ players: [{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }], seed: 5, teams: 'pairs' });
  s.turn = 0;
  const pl = s.players[0], all = [...pl.hand, ...pl.deck];
  pl.hand = ranks.map((r) => { const i = all.findIndex((c) => c.rank === r); return all.splice(i, 1)[0]; });
  pl.deck = all;
  return s;
}
{
  const s = teamSetup(['A', '3', '7', 'J', 'K']);
  eq([s.teams, s.players.map((p) => p.seat)], [[0, 1, 0, 1], [0, 1, 3, 4]], 'four players make two teams with partners opposite');
  eq(keys(s, 'A'), ['x', 'x:2'], 'an ace can bring out your own peg or your partner\'s');
  s.players[2].pegs[0] = { zone: 'main', idx: 50, fast: false };   // partner (seat 3)
  s.players[0].pegs[0] = { zone: 'main', idx: 48, fast: false };   // you
  s.players[1].pegs[0] = { zone: 'main', idx: 53, fast: false };   // opponent
  ok(keys(s, '3').includes('m:fwd:2.0>main.53'), 'you can move a partner\'s peg, and it bumps opponents');
  ok(keys(s, '3').includes('m:fwd:0>main.51'), 'your peg may hop over your partner\'s');
  s.players[0].pegs[0] = { zone: 'main', idx: 47, fast: false };
  const hit = FT.applyMove(s, card(s, '3'), 'm:fwd:0>main.50');
  eq(hit.players[2].pegs[0].zone, 'pen', 'landing on your partner sends that peg back to its pen');
  ok(keys(s, '7').includes('m:fwd:0>main.51|2.0>main.53'), 'a seven can be split between you and your partner');
  ok(keys(s, 'J').includes('s:1.0-2.0') && keys(s, 'J').includes('s:0.0-1.0'), 'a jack can swap a partner\'s peg with an opponent\'s');
  s.players[2].pegs[1] = { zone: 'main', idx: 14, fast: false, landed: true };
  eq(keys(s, 'A'), ['m:fwd:2.1>main.15', 'm:fwd:2.1>main.28'], 'a partner\'s fast-track peg must be moved first');
  s.players[2].pegs[1] = { zone: 'bull', idx: 0, fast: false };
  ok(keys(s, 'K').includes('b:2.1'), 'a king can bring your partner out of the bull\'s eye');
}
{
  const s = teamSetup(['2', '3', '5', '9', '10']);
  const home = [0, 1, 2, 3].map((i) => ({ zone: 'home' as FT.Zone, idx: i, fast: false }));
  s.players[0].pegs = home.map((x) => ({ ...x }));
  s.players[2].pegs = home.map((x) => ({ ...x })); s.players[2].pegs[0] = { zone: 'main', idx: FT.homeEntrance(3) - 1, fast: false };
  eq(keys(s, '2'), ['m:fwd:2.0>home.0'], 'with your pegs home you play your cards for your partner');
  const t = FT.applyMove(s, card(s, '2'), 'm:fwd:2.0>home.0');
  eq([t.winner, t.winners], [0, [0, 2]], 'the team wins when both partners are home');
  const u = FT.createGame({ players: 'abcdef'.split('').map((n) => ({ name: n })), seed: 2, teams: 'triples' });
  eq(u.teams, [0, 1, 0, 1, 0, 1], 'six players can make two teams of three');
}
{
  const s = setup(['4', '5', '2', '9', '10'], [{ zone: 'main', idx: 3 }]);
  eq(keys(s, '4'), ['m:back:0>bull.0', 'm:back:0>main.83'], 'a 4 that reaches a corner on its third step back may take the last step into the bull\'s eye');
  const t = FT.applyMove(s, card(s, '4'), 'm:back:0>bull.0');
  eq(t.players[0].pegs[0].zone, 'bull', 'the peg is in the bull\'s eye after backing in');
  const u = setup(['4', '5', '2', '9', '10'], [{ zone: 'main', idx: 5 }]);
  eq(keys(u, '4'), ['m:back:0>main.1'], 'no bull\'s eye when the corner is not reached with exactly one step left');
}
// --- fast track: where a peg may leave it, and which peg must move first
{
  // Seat 0: own corner 0, entry corner (first after the pen exit) 14. Other corners: 28, 42, 56, 70.
  const mustMove = (st: FT.GameState, g: number, name: string) => {
    st.turn = 0;
    const all = st.players[0].hand.flatMap((c) => FT.legalMoves(st, c.id));
    ok(all.length > 0 && all.every((m) => m.type === 'none' || (m.type === 'penalty' ? m.g === g : m.type === 'swap' ? (m.a.p === 0 && m.a.g === g) || (m.b.p === 0 && m.b.g === g) : m.type === 'move' && m.parts[0].p === 0 && m.parts[0].g === g)), name);
  };
  // Backing onto the entry corner: on the fast track, must move first, may still choose either way.
  let s = setup(['4', '3', '2', '9', '10'], [{ zone: 'main', idx: 18 }, { zone: 'main', idx: 30 }]);
  let t = FT.applyMove(s, card(s, '4'), 'm:back:0>main.14');
  eq(t.players[0].pegs[0], { zone: 'main', idx: 14, fast: false, landed: true }, 'backing a 4 onto the entry corner puts the peg on the fast track');
  mustMove(t, 0, 'a peg backed onto a corner must be moved before any other');
  s = setup(['3', '5', '2', '9', '10'], [{ zone: 'main', idx: 14, landed: true }]);
  eq(keys(s, '3'), ['m:fwd:0>main.17', 'm:fwd:0>main.56'], 'on the entry corner a peg may leave along the track or go corner to corner');
  // Backing or walking onto any other corner commits the peg.
  s = setup(['4', '3', '2', '9', '10'], [{ zone: 'main', idx: 32 }, { zone: 'main', idx: 60 }]);
  t = FT.applyMove(s, card(s, '4'), 'm:back:0>main.28');
  eq(t.players[0].pegs[0], { zone: 'main', idx: 28, fast: true }, 'backing onto a later corner commits the peg to the fast track');
  mustMove(t, 0, 'a committed peg must be moved first');
  s = setup(['5', '2', '3', '9', '10'], [{ zone: 'main', idx: 23 }]);
  t = FT.applyMove(s, card(s, '5'), 'm:fwd:0>main.28');
  eq(t.players[0].pegs[0], { zone: 'main', idx: 28, fast: true }, 'walking onto a later corner commits the peg too');
  t.turn = 0; s = t; s.players[0].hand = setup(['2', '3', '9', '10', '8']).players[0].hand;
  eq(keys(s, '2'), ['m:fwd:0>main.56'], 'past the entry corner a peg cannot leave the fast track');
  eq(keys(s, '8'), ['m:fwd:0>main.4'], 'it leaves only at its own colour, then walks on toward home');
  eq(keys(setup(['4', '3', '2', '9', '10'], [{ zone: 'main', idx: 28, fast: true }]), '4'), ['none'], 'a committed peg cannot back off the fast track');
  // Jack swaps
  s = setup(['J', '3', '2', '9', '10'], [{ zone: 'main', idx: 20 }, { zone: 'main', idx: 33 }], [{ zone: 'main', idx: 14 }]);
  t = FT.applyMove(s, card(s, 'J'), 's:0.0-1.0');
  eq([t.players[0].pegs[0], t.players[1].pegs[0]], [{ zone: 'main', idx: 14, fast: false, landed: true }, { zone: 'main', idx: 20, fast: false }], 'a Jack swap onto a corner puts your peg on the fast track');
  eq(t.turn, 0, 'a Jack plays again');
  mustMove(t, 0, 'after a Jack swap onto a corner that peg must move next');
  s = setup(['J', '3', '2', '9', '10'], [{ zone: 'main', idx: 28, fast: true }], [{ zone: 'main', idx: 20 }]);
  t = FT.applyMove(s, card(s, 'J'), 's:0.0-1.0');
  eq(t.players[1].pegs[0], { zone: 'main', idx: 28, fast: true }, 'the other player\'s peg swapped onto a corner is on the fast track for them');
  // Leaving the bull's eye: the peg lands on its own colour's corner and must move before anything else.
  s = setup(['K', '3', '2', '9', 'A'], [{ zone: 'bull', idx: 0 }, { zone: 'main', idx: 30 }]);
  t = FT.applyMove(s, card(s, 'K'), 'b:0');
  eq(t.players[0].pegs[0], { zone: 'main', idx: 0, fast: false, landed: true }, 'a peg leaving the bull\'s eye is on the fast track at its own colour');
  eq(t.turn, 0, 'a King plays again');
  mustMove(t, 0, 'after leaving the bull\'s eye that peg must move first');
  t.turn = 0; t.players[0].hand = setup(['3', 'A', '9', '10', '8'], []).players[0].hand;
  eq(keys(t, '3'), ['m:fwd:0>main.3'], 'from its own colour it can only walk on toward home');
  eq(keys(t, 'A'), ['m:fwd:0>main.1'], 'no new peg may leave the pen while a peg is on the fast track');
  let u2 = FT.applyMove(t, card(t, '3'), 'm:fwd:0>main.3');
  eq(u2.players[0].pegs[0], { zone: 'main', idx: 3, fast: false }, 'once it walks off the corner it is an ordinary peg again');
  u2.turn = 0; u2.players[0].hand = setup(['2', 'A', '9', '10', '8'], []).players[0].hand;
  ok(keys(u2, '2').includes('m:fwd:1>main.32') && keys(u2, 'A').includes('x'), 'and the other pegs are free to move again');
  // Two pegs on the fast track: the one nearest its exit goes first, then the other.
  s = setup(['2', '3', '5', '9', '10'], [{ zone: 'main', idx: 28, fast: true }, { zone: 'main', idx: 56, fast: true }, { zone: 'main', idx: 33 }]);
  ok(FT.legalMoves(s, card(s, '2')).every((m) => m.type === 'move' && m.parts[0].g === 1), 'with two pegs on the fast track, the one nearest its own colour moves first');
  t = FT.applyMove(s, card(s, '5'), 'm:fwd:1>main.3'); t.turn = 0; t.players[0].hand = setup(['2', '3', '9', '10', '8'], []).players[0].hand;
  ok(FT.legalMoves(t, card(t, '2')).every((m) => m.type === 'move' && m.parts[0].g === 0), 'when it has left, the next fast-track peg must move');
  // A 7 with a peg on the fast track: the split has to start with that peg.
  s = setup(['7', '3', '5', '9', '10'], [{ zone: 'main', idx: 70, fast: true }, { zone: 'main', idx: 33 }]);
  ok(FT.legalMoves(s, card(s, '7')).every((m) => m.type === 'move' && m.parts[0].g === 0), 'a 7 must move the fast-track peg first, alone or as the first part of a split');
  ok(FT.legalMoves(s, card(s, '7')).some((m) => m.type === 'move' && m.parts.length === 2 && m.parts[1].g === 1), 'once the split takes it off the fast track, the rest may go to another peg');
  // House rule off: corners mark nothing, as before.
  s = setup(['5', '2', '3', '9', '10'], [{ zone: 'main', idx: 23 }]); s.rules.cornerIsFastTrack = false;
  t = FT.applyMove(s, card(s, '5'), 'm:fwd:0>main.28');
  eq(t.players[0].pegs[0], { zone: 'main', idx: 28, fast: false }, 'with the house rule, resting on a corner does not commit a peg');
}
{
  const s = FT.createGame({ players: ['Ann', 'Ben', 'Ann', 'Ben'].map((name) => ({ name })), seed: 9, double: true, colors: [1, 3, 5, 0] });
  eq([s.double, s.teams, s.colors], [true, [0, 1, 0, 1], [1, 3, 5, 0]], 'two colours each: a person\'s two colours are partners');
  const v = FT.viewFor(s, 0);
  ok(v.players[0].hand && v.players[2].hand && !v.players[1].hand && !v.players[3].hand, 'you see both of your own hands and nobody else\'s');
  const ids = (st: FT.GameState, i: number) => [st.players[i].hand, st.players[i].deck, st.players[i].discard].map((x) => x.map((c) => c.id).join(','));
  eq(ids(s, 0), ids(s, 2), 'two colours each: a person\'s two colours share one deck and one hand');
  ok(s.players[0].hand.length === 5 && s.players[0].deck.length === 49, 'that one deck is a full 54 cards: five in hand, 49 to draw');
  { // play a long stretch: the shared cards must stay identical, complete and free of duplicates
    let g = s, bad = '';
    for (let k = 0; k < 400 && g.winner === null && !bad; k++) {
      const c = FT.chooseBotMove(g, 'easy'); g = FT.applyMove(g, c.cardId, c.move.key);
      for (const i of [0, 1]) {
        if (JSON.stringify(ids(g, i)) !== JSON.stringify(ids(g, i + 2))) bad = 'copies differ';
        const all = [...g.players[i].hand, ...g.players[i].deck, ...g.players[i].discard].map((c) => c.id);
        if (all.length !== 54 || new Set(all).size !== 54) bad = `person ${i} holds ${all.length} cards, ${new Set(all).size} different`;
      }
    }
    eq(bad, '', 'two colours each: one complete deck per person through a long game');
  }
  eq(FT.createGame({ players: [{ name: 'a' }, { name: 'b' }], colors: [2, 2] }).colors, undefined, 'bad colour lists are ignored');
}
// --- winning
{
  const s = setup(['2', '3', '5', '9', '10'], [{ zone: 'home', idx: 3 }, { zone: 'home', idx: 2 }, { zone: 'home', idx: 1 }, { zone: 'main', idx: E0 - 1 }]);
  const t = FT.applyMove(s, card(s, '2'), 'm:fwd:3>home.0');
  eq(t.winner, 0, 'all four home wins');
}
// --- hidden information
{
  const s = setup(['2', '3', '5', '9', '10']);
  const v = FT.viewFor(s, 0);
  ok(v.players[0].hand!.length === 5 && v.players[1].hand === null && !('deck' in v.players[0]), 'view hides other hands and all decks');
}

// --- full games between bots, checking invariants every move
function check(s: FT.GameState, label: string) {
  const seen = new Set<string>();
  s.players.forEach((pl) => {
    if (pl.deck.length + pl.hand.length + pl.discard.length !== 54) throw new Error(label + ': card count');
    const ids = new Set([...pl.deck, ...pl.hand, ...pl.discard].map((c) => c.id));
    if (ids.size !== 54) throw new Error(label + ': duplicate card');
    pl.pegs.forEach((peg, g) => {
      const k = peg.zone === 'main' || peg.zone === 'bull' ? `${peg.zone}.${peg.idx}` : `${peg.zone}.${pl.seat}.${peg.idx}`;
      if (seen.has(k)) throw new Error(label + ': two pegs on ' + k);
      seen.add(k);
      if ((peg.fast || peg.landed) && !(peg.zone === 'main' && FT.isFT(peg.idx))) throw new Error(label + ': fast flag off the fast track');
      if (peg.fast && peg.landed) throw new Error(label + ': both fast flags');
      if (peg.zone === 'pen' && peg.idx !== g) throw new Error(label + ': pen slot');
      if (peg.zone === 'home' && (peg.idx < 0 || peg.idx > 3)) throw new Error(label + ': home index');
    });
  });
}
let games = 0, totalMoves = 0, maxMoves = 0; const kinds: Record<string, number> = {};
for (let n = 2; n <= 6; n++) {
  for (let seed = 1; seed <= 8; seed++) {
    const teams: FT.TeamMode = seed % 4 === 1 && (n === 4 || n === 6) ? 'pairs' : seed % 4 === 2 && n === 6 ? 'triples' : null;
    let s = FT.createGame({ players: Array.from({ length: n }, (_, i) => ({ name: 'p' + i, bot: true })), seed: seed * 31 + n, teams, rules: { jokerBackOne: seed % 5 === 0, cornerIsFastTrack: seed % 7 !== 0 } });
    const random = seed % 3 === 0; // a third of the games use random legal moves to reach odd positions
    let r = seed;
    while (s.winner === null && s.moveCount < 20000) {
      let cardId: number, move: FT.Move;
      if (random) {
        const hand = s.players[s.turn].hand;
        r = (r * 1103515245 + 12345) & 0x7fffffff;
        cardId = hand[r % hand.length].id;
        const ms = FT.legalMoves(s, cardId);
        if (!ms.length) throw new Error('no legal moves');
        r = (r * 1103515245 + 12345) & 0x7fffffff;
        move = ms[r % ms.length];
      } else ({ cardId, move } = FT.chooseBotMove(s));
      kinds[move.type] = (kinds[move.type] || 0) + 1;
      s = FT.applyMove(s, cardId, move.key);
      check(s, `n=${n} seed=${seed} move=${s.moveCount}`);
    }
    if (!random) ok(s.winner !== null, `bot game finishes (n=${n}, seed=${seed})`);
    if (!random) { games++; totalMoves += s.moveCount; maxMoves = Math.max(maxMoves, s.moveCount); }
  }
}
console.log(`bot games: ${games}, avg cards played ${Math.round(totalMoves / games)}, longest ${maxMoves}`);
console.log('move kinds seen:', JSON.stringify(kinds));
console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
