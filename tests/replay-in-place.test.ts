// 記録の再生を、選択ごとに写さずに1つの局面をその場で進めて行う（2026-11-29、オンライン版の終盤の取り消しの時間切れ）。
// 写して進めた結果（applyMove を順に適用した局面）と、チェックポイントの印を含めて一致することを確かめる。
import { describe, expect, it } from 'vitest';
import { applyMove, createGame, getOptions, isGameOver } from '../src/game/engine.ts';
import { replay, undoLast, undoToTurnStart } from '../src/game/history.ts';
import type { GameState } from '../src/game/types.ts';

const selfPlay = (playerCount: number, seed: number): GameState[] => {
  const states = [createGame({ playerCount }, seed)];
  let k = seed * 7 + 1;
  let s = states[0]!;
  while (!isGameOver(s) && s.log.length < 5000) {
    const all = getOptions(s);
    const options = all.filter((o) => o.id !== 'pass' || (k = (k * 48271) % 2147483647) % 10 === 0);
    const pool = options.length > 0 ? options : all;
    k = (k * 48271) % 2147483647;
    s = applyMove(s, pool[k % pool.length]!.id);
    states.push(s);
  }
  return states;
};

describe('記録の再生（その場で進める）', () => {
  it('終局まで、写して進めた局面とチェックポイントの印まで一致する', () => {
    // rules.md v0.8 15-1-2、19-6-3（巻き戻しとチェックポイント）
    for (const [playerCount, seed] of [
      [3, 5],
      [4, 9],
    ] as const) {
      const states = selfPlay(playerCount, seed);
      const last = states[states.length - 1]!;
      expect(isGameOver(last)).toBe(true);
      const moves = last.log.map((e) => e.move);
      for (const n of [0, 1, Math.floor(moves.length / 2), moves.length - 1, moves.length]) {
        expect(replay(last.config, last.seed, moves.slice(0, n))).toEqual(states[n]);
      }
    }
  });

  it('取り消し（直前・手番の最初）も、写して進めた局面と一致する', () => {
    // rules.md v0.8 15-1-2
    const states = selfPlay(3, 11);
    for (let n = 1; n < states.length; n += 37) {
      const s = states[n]!;
      const back = undoLast(s);
      if (back !== null) expect(back).toEqual(states[n - 1]);
      const start = undoToTurnStart(s);
      if (start !== null) expect(start).toEqual(states[start.log.length]);
    }
  });
});
