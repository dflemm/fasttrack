// Invariant check over simulated games: a peg that has jumped corner to corner never gets a move that leaves the fast track before its own colour.
// Run: npx esbuild engine/test/leak.ts --bundle --platform=node --outfile=build/leak.js --log-level=warning && node build/leak.js
import * as E from '../src/engine';
const SECTION = 14, N = 84;
const isFT = (i: number) => i % SECTION === 0;
let found = 0, checked = 0;
const kinds: Record<string, number> = {};
for (let seed = 1; seed <= 30 && found < 6; seed++) {
  for (const cfg of [{ n: 4 }, { n: 2 }, { n: 6 }, { n: 4, teams: 'pairs' as const }]) {
    let s = E.createGame({ players: Array.from({ length: cfg.n }, (_, i) => ({ name: 'P' + i, bot: true })), seed: seed * 7 + cfg.n, teams: (cfg as any).teams });
    const hopped: Record<string, boolean> = {};
    for (let t = 0; t < 1500 && s.winner === null; t++) {
      const p = s.turn;
      for (const c of s.players[p].hand) for (const m of E.legalMoves(s, c.id)) {
        if (m.type !== 'move') continue;
        for (const part of m.parts) {
          const peg = s.players[part.p].pegs[part.g], seat = s.players[part.p].seat, own = (seat * SECTION) % N;
          if (!hopped[part.p + '.' + part.g] || peg.zone !== 'main' || !isFT(peg.idx) || peg.idx === own) continue;
          checked++;
          const first = part.path[0];
          const hop = first.zone === 'main' && ((first.idx - peg.idx + N) % N) === SECTION;
          if (!hop) { const k = `${m.dir} rank=${c.rank} parts=${m.parts.length} flags fast=${peg.fast} landed=${!!peg.landed}`; kinds[k] = (kinds[k] || 0) + 1; found++; }
        }
      }
      const ch = E.chooseBotMove(s, 'easy');
      const before = s;
      if (ch.move.type === 'move') for (const part of ch.move.parts) {
        const peg = before.players[part.p].pegs[part.g]; let cur = peg.idx, h = hopped[part.p + '.' + part.g] || false;
        for (const st of part.path) { if (st.zone === 'main' && peg.zone === 'main' && ((st.idx - cur + N) % N) === SECTION && isFT(cur)) h = true; cur = st.idx; }
        hopped[part.p + '.' + part.g] = h && part.to.zone === 'main' && isFT(part.to.idx);
      } else if (ch.move.type === 'swap') { hopped[ch.move.a.p + '.' + ch.move.a.g] = false; hopped[ch.move.b.p + '.' + ch.move.b.g] = false; }
      else if (ch.move.type === 'penalty') hopped[ch.move.p + '.' + ch.move.g] = false;
      s = E.applyMove(s, ch.cardId, ch.move.key);
      // bumped pegs
      s.players.forEach((pl, pi) => pl.pegs.forEach((pg, gi) => { if (pg.zone !== 'main') hopped[pi + '.' + gi] = false; }));
    }
  }
}
console.log('checked', checked, 'violations', found, kinds);
