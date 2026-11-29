// Plays bot levels against each other to check that hard beats medium beats easy.
import * as FT from '../src/engine';
function match(a: FT.BotLevel, b: FT.BotLevel, games: number, n = 2) {
  let wins = 0, ms = 0, moves = 0;
  for (let g = 0; g < games; g++) {
    const seatA = g % n; // rotate who goes where
    let s = FT.createGame({ players: Array.from({ length: n }, (_, i) => ({ name: 'p' + i, bot: true })), seed: 1000 + g * 7 });
    while (s.winner === null && s.moveCount < 6000) {
      const lvl = s.turn === seatA ? a : b, t0 = Date.now();
      const c = FT.chooseBotMove(s, lvl);
      if (lvl === 'hard') { ms += Date.now() - t0; moves++; }
      s = FT.applyMove(s, c.cardId, c.move.key);
    }
    if (s.winner === seatA) wins++;
  }
  return { rate: Math.round((wins / games) * 100), ms: moves ? (ms / moves).toFixed(1) : '-' };
}
const G = +(process.argv[2] || 60);
const mE = match('medium', 'easy', G), hE = match('hard', 'easy', G), hM = match('hard', 'medium', G);
console.log(`2 players, ${G} games each: medium beats easy ${mE.rate}% | hard beats easy ${hE.rate}% | hard beats medium ${hM.rate}% | hard thinks ${hM.ms} ms per card`);
const h4 = match('hard', 'medium', G, 4), e4 = match('easy', 'medium', G, 4);
console.log(`4 players (one against three medium bots, fair share 25%): hard wins ${h4.rate}% | easy wins ${e4.rate}%`);
