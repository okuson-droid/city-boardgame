// 知見の台帳の道具（指示書 2026-12-08 知見の台帳 5、8）の単体テスト。play:stats（記録から指標を出す）と
// play:ledger-check（台帳と配布物の検査）を確かめる。ルールの条項ではなく指示書の節を各ケースに書く。

import { describe, expect, it } from 'vitest';
import { GAME_DATA } from '../src/data/index.ts';
import { applyMove, createGame, finalScores, getOptions, queries, type GameState } from '../src/game/index.ts';
import { checkLedger, parseLedger, independentCount } from '../tools/play/ledger.ts';
import { newRecord, type PlayRecord } from '../tools/play/record.ts';
import { gameStats, statsMarkdown } from '../tools/play/stats.ts';
import { playout } from './helpers/playout.ts';

const recordOf = (seed: number): PlayRecord => {
  const { moves } = playout(3, seed, 5000);
  return { ...newRecord({ playerCount: 3 }, seed), moves };
};

describe('play:stats（指示書 2026-12-08 5-1）', () => {
  it('専用スペース（space:）の選択をラウンドと席ごとに数え、使ったスペースとは分けて出す', () => {
    // 指示書 2026-12-08 5-1。K-145 の数え方は専用スペースを含める（ユーザー決定 2026-12-09）
    let total = 0;
    for (const seed of [11, 12, 21]) {
      const record = recordOf(seed);
      const stats = gameStats(record);
      let state: GameState = createGame(record.config, record.seed);
      const counts = new Map<number, number>();
      for (const m of record.moves) {
        if (m.startsWith('space:')) {
          const option = getOptions(state).find((o) => o.id === m);
          if (option !== undefined) counts.set(option.player, (counts.get(option.player) ?? 0) + 1);
        }
        state = applyMove(state, m);
      }
      for (const seat of stats.seats) {
        expect(seat.rounds.reduce((sum, r) => sum + r.dedicatedSpaces.length, 0)).toBe(counts.get(seat.seat) ?? 0);
        for (const r of seat.rounds) expect(r.dedicatedSpaces.every((x) => !x.startsWith('space:'))).toBe(true);
      }
      total += [...counts.values()].reduce((a, c) => a + c, 0);
    }
    expect(total).toBeGreaterThan(0);
  });
  it('乱択プレイアウトの記録で、全席・全ラウンドの値を返し、終局時の得点が finalScores と一致する', () => {
    // 指示書 2026-12-08 8（play:stats）
    for (const seed of [11, 12]) {
      const record = recordOf(seed);
      const stats = gameStats(record);
      expect(stats.stoppedAt).toBeNull();
      expect(stats.replayed).toBe(record.moves.length);
      let state: GameState = createGame(record.config, record.seed);
      for (const m of record.moves) state = applyMove(state, m);
      const finals = finalScores(state);
      for (const seat of stats.seats) {
        expect(seat.rounds).toHaveLength(GAME_DATA.params.rounds);
        expect(seat.final?.total).toBe(finals.find((f) => f.player === seat.seat)?.total);
        expect(seat.final?.rank).toBe(finals.find((f) => f.player === seat.seat)?.rank);
      }
      expect(statsMarkdown(stats)).toContain('最終得点（順位）');
    }
  });

  it('各ラウンド終了時の通常ワーカー・建物・インフラ・軍事が、その時点の局面の queries の値と一致する', () => {
    // 指示書 2026-12-08 8（play:stats）。ラウンド終了時はラウンドを進める選択の直前の局面とする（stats.ts の冒頭）。
    const record = recordOf(21);
    const stats = gameStats(record);
    let state: GameState = createGame(record.config, record.seed);
    const ends: GameState[] = [];
    for (const m of record.moves) {
      const next = applyMove(state, m);
      if (state.phase !== 'draft' && (next.round > state.round || next.phase === 'over')) ends.push(state);
      state = next;
    }
    expect(ends).toHaveLength(GAME_DATA.params.rounds);
    ends.forEach((end, i) => {
      for (const seat of stats.seats) {
        const r = seat.rounds[i];
        const p = queries.playerOf(end, seat.seat);
        expect(r?.round).toBe(end.round);
        expect(r?.regularWorkers).toBe(queries.workerSummary(p).regularOwned);
        expect(r?.buildings.house).toBe(queries.buildingCount(p, 'house'));
        expect(r?.land).toBe(queries.landCount(p));
        expect(r?.infra).toBe(p.infraLevel);
        expect(r?.military).toBe(p.militaryLevel);
      }
    });
  });

  it('襲撃の結果はラウンドを進める選択の中で処理されたものも各ラウンドに入る', () => {
    // 指示書 2026-12-08 5-1（襲撃の結果と失点）。ゲーム18の分析で「-」になった不具合の再発防止
    const record = recordOf(51);
    const stats = gameStats(record);
    let state: GameState = createGame(record.config, record.seed);
    for (const m of record.moves) state = applyMove(state, m);
    for (const seat of stats.seats) {
      const raids = state.events.filter((e) => e.type === 'raid' && e.player === seat.seat).length;
      expect(seat.rounds.filter((r) => r.raid !== null)).toHaveLength(raids);
    }
  });

  it('再生できない手のある記録は、再生できた手数までを返し、その旨を出す', () => {
    // 指示書 2026-12-08 5-1（いまのデータで再生できない記録）
    const record = recordOf(31);
    const broken = { ...record, moves: [...record.moves.slice(0, 40), 'no-such-move', ...record.moves.slice(40)] };
    const stats = gameStats(broken);
    expect(stats.replayed).toBe(40);
    expect(stats.stoppedAt).toContain('41手目');
    expect(stats.seats.every((s) => s.final === null)).toBe(true);
    expect(statsMarkdown(stats)).toContain('再生できない手があった');
  });

  it('山札の順序を出さない', () => {
    // 指示書 2026-12-08 8（視点の制限はないが、山札の順序は出さない）
    const json = JSON.stringify(gameStats(recordOf(41)));
    expect(json).not.toContain('civDeck');
    expect(json).not.toContain('scDeck');
  });
});

const LEDGER = `# 知見の台帳

## 対局の一覧

| 対局 | シード | キャラクター | モデル |
|---|---|---|---|
| G1 | 101 | hero・saint・merchant | Fable |
| G2 | 102 | hero・saint・merchant | Fable |
| G3 | 103 | artist・saint・merchant | Fable |
| G12 | 1212 | hero・saint・merchant | Fable |
| G13 | 1212 | merchant・hero・saint | Fable |
| G24 | 2408 | hero・merchant・bureaucrat・designer | Fable |
| G25 | 2508 | designer・artist・hero・merchant | Fable |

## 戦略

### K-001 住宅を早く建てる
- 種類：戦略　確度：支持　配布：knowledge-play
- 主張：第2ラウンドまでに住宅4軒。
- 条件：全キャラクター。
- 確かめ方：R2 の住宅の軒数（play:stats）と最終得点。
- 支持：G1 P0（4軒、200・1位）、G2 P1（5軒、190・1位）
- 反例：なし
- 4人戦：確度：仮説　支持：G25 P3（192、相手は G24 の豪商196）　反例：なし
- 参照：bld:house　確かめた版：38ffdd3d

### K-002 同じ局の重複
- 種類：戦略　確度：仮説　配布：strategy
- 主張：……
- 支持：G12 P0、G13 P1
- 反例：なし
- 参照：params.workers　確かめた版：38ffdd3d

## ルールの事実

### K-003 輸出の追加の金は1回のアクションに1回
- 種類：ルールの事実　確度：確認済み　配布：knowledge-play
- 確かめ方：ref の効果文と move --dry-run。
- 参照：act:export　確かめた版：38ffdd3d

### K-004 古い数値
- 種類：注意　確度：要再確認　配布：なし
- 参照：params.costs　確かめた版：f4ec8c2e

## 棄却

- K-005 1回の建築で同じ種類は1軒だけ（G8 の観察。誤り：建築は同じ種類を複数建てられる）
`;

const DISTS = [
  { name: 'knowledge-play.md', text: '- 住宅を早く建てる。[K-001]\n- 輸出の追加の金は1回だけ。[K-003]\n', limit: 3072 },
  { name: 'strategy.md', text: '- 同じ局の重複（仮説）[K-002]\n', limit: 4096 },
];

describe('play:ledger-check（指示書 2026-12-08 5-2）', () => {
  it('正しい台帳と配布物で通る', () => {
    // 指示書 2026-12-08 8（play:ledger-check）
    expect(checkLedger(LEDGER, DISTS)).toEqual([]);
  });

  it('同じシードとキャラクターの組の対局は1局と数える', () => {
    // 指示書 2026-12-08 2-4（独立した局）
    const ledger = parseLedger(LEDGER);
    expect(independentCount(ledger, ['G12', 'G13'])).toBe(1);
    expect(independentCount(ledger, ['G1', 'G2', 'G12'])).toBe(3);
  });

  it('識別子の重複・確度と支持の数の食い違い・上限の超過・台帳にない識別子・要再確認の掲載を違反として出す', () => {
    // 指示書 2026-12-08 8（play:ledger-check）
    const dup = LEDGER.replace('### K-002', '### K-001');
    expect(checkLedger(dup, DISTS).some((v) => v.includes('K-001') && v.includes('回ある'))).toBe(true);
    const weak = LEDGER.replace('- 支持：G1 P0（4軒、200・1位）、G2 P1（5軒、190・1位）', '- 支持：G1 P0（4軒、200・1位）');
    expect(checkLedger(weak, DISTS).some((v) => v.startsWith('K-001') && v.includes('2局以上'))).toBe(true);
    const sameGame = LEDGER.replace('確度：仮説　配布：strategy', '確度：支持　配布：strategy');
    expect(checkLedger(sameGame, DISTS).some((v) => v.startsWith('K-002') && v.includes('支持 1'))).toBe(true);
    const big = [{ name: 'knowledge-play.md', text: 'あ'.repeat(1100), limit: 3072 }];
    expect(checkLedger(LEDGER, big).some((v) => v.includes('上限 3072'))).toBe(true);
    const unknown = [{ name: 'strategy.md', text: '- 何か [K-099]', limit: 4096 }];
    expect(checkLedger(LEDGER, unknown).some((v) => v.includes('台帳にない K-099'))).toBe(true);
    const stale = [{ name: 'strategy.md', text: '- 古い [K-004]', limit: 4096 }];
    expect(checkLedger(LEDGER, stale).some((v) => v.includes('要再確認の K-004'))).toBe(true);
    const rejected = [{ name: 'strategy.md', text: '- 誤り [K-005]', limit: 4096 }];
    expect(checkLedger(LEDGER, rejected).some((v) => v.includes('棄却した K-005'))).toBe(true);
    const unmarked = [{ name: 'strategy.md', text: '- 重複 [K-002]', limit: 4096 }];
    expect(checkLedger(LEDGER, unmarked).some((v) => v.includes('（仮説）'))).toBe(true);
  });

  it('書式の誤り（行数・種類・確度・確かめた版・対局の一覧にない対局）を出す', () => {
    // 指示書 2026-12-08 2-3、5-2
    const long = LEDGER.replace('- 反例：なし\n- 4人戦：', '- 反例：なし\n- a\n- 4人戦：');
    expect(checkLedger(long, DISTS).some((v) => v.startsWith('K-001') && v.includes('行ある'))).toBe(true);
    const badKind = LEDGER.replace('種類：戦略　確度：支持', '種類：作戦　確度：支持');
    expect(checkLedger(badKind, DISTS).some((v) => v.includes('種類が決まった語でない'))).toBe(true);
    const noVersion = LEDGER.replace('- 参照：bld:house　確かめた版：38ffdd3d', '- 参照：bld:house');
    expect(checkLedger(noVersion, DISTS).some((v) => v.startsWith('K-001') && v.includes('確かめた版がない'))).toBe(true);
    const unknownGame = LEDGER.replace('G2 P1（5軒', 'G9 P1（5軒');
    expect(checkLedger(unknownGame, DISTS).some((v) => v.includes('対局の一覧にない対局 G9'))).toBe(true);
    const factAsHypothesis = LEDGER.replace('種類：ルールの事実　確度：確認済み', '種類：ルールの事実　確度：仮説');
    expect(checkLedger(factAsHypothesis, DISTS).some((v) => v.startsWith('K-003'))).toBe(true);
  });

  it('確度を人数ごとに数える：4人戦の局は「4人戦：」の行に書き、3人戦の行と別に数える', () => {
    // 指示書 2026-12-08 2-4。人数ごとに数える（ユーザー決定 2026-12-14）
    const item = parseLedger(LEDGER).items.find((i) => i.id === 'K-001');
    expect(item?.support).toEqual(['G1', 'G2']);
    expect(item?.fourPlayer).toEqual({ confidence: '仮説', support: ['G25'], counter: [] });
    const mixed = LEDGER.replace('- 支持：G1 P0（4軒、200・1位）', '- 支持：G1 P0（4軒、200・1位）、G24 P0（4軒）');
    expect(checkLedger(mixed, DISTS).some((v) => v.startsWith('K-001') && v.includes('4人戦の対局 G24'))).toBe(true);
    const threeInFour = LEDGER.replace('支持：G25 P3（192', '支持：G3 P2（192');
    expect(checkLedger(threeInFour, DISTS).some((v) => v.startsWith('K-001（4人戦）') && v.includes('4人戦でない対局 G3'))).toBe(true);
    const weakFour = LEDGER.replace('4人戦：確度：仮説', '4人戦：確度：支持');
    expect(checkLedger(weakFour, DISTS).some((v) => v.startsWith('K-001（4人戦）') && v.includes('支持 1'))).toBe(true);
    const perGame = LEDGER.replace('4人戦：確度：仮説　支持：G25 P3（192、相手は G24 の豪商196）', '4人戦：確度：支持　支持：G24 局（輸入・福祉の5段が8手目まで）、G25 局（同じ）');
    // 局全体で判定する項目は「G24 局」で数える（ユーザー決定 2026-12-14）
    expect(parseLedger(perGame).items.find((i) => i.id === 'K-001')?.fourPlayer?.support).toEqual(['G24', 'G25']);
    expect(checkLedger(perGame, DISTS)).toEqual([]);
    // 4人戦の行は棄却を書ける。反例2局以上で反例が支持以上（ユーザー決定 2026-12-25）
    const rejectFour = LEDGER.replace('4人戦：確度：仮説　支持：G25 P3（192、相手は G24 の豪商196）　反例：なし', '4人戦：確度：棄却　支持：なし　反例：G24 P1（196）、G25 P3（192）');
    expect(checkLedger(rejectFour, DISTS)).toEqual([]);
    const weakReject = LEDGER.replace('4人戦：確度：仮説　支持：G25 P3（192、相手は G24 の豪商196）　反例：なし', '4人戦：確度：棄却　支持：なし　反例：G25 P3（192）');
    expect(checkLedger(weakReject, DISTS).some((v) => v.startsWith('K-001（4人戦）') && v.includes('棄却には'))).toBe(true);
    const strongFour = LEDGER.replace('4人戦：確度：仮説　支持：G25 P3（192、相手は G24 の豪商196）', '4人戦：確度：支持　支持：G25 P3（192）、G24 P1（196）');
    expect(checkLedger(strongFour, DISTS)).toEqual([]);
  });
});
