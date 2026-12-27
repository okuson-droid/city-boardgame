// 全体の目標（計画都市・自然公園）の進み具合・登録・知らせ・注意・下見の検査（指示書 2026-12-09 長期目標 3、decisions.md 3-11）。
// 進み具合は src/game/goals.ts、表示と登録は tools/play/goals.ts。判定は planned.ts（plannedCityMatches・natureParkScore）に頼る。

import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUILDINGS, GAME_DATA, type Building } from '../src/data/index.ts';
import { CELL_IDS, cellAtAxial, getCell, rotateAxial, type CellId } from '../src/game/board.ts';
import { remainingBuildingStock } from '../src/game/core.ts';
import { declarablePlannedCities, natureParkScore, plannedCityMatches } from '../src/game/planned.ts';
import { applyMove, decider, getOptions, pitfallLines, pitfalls, queries, replay, type GameState, type Reservation } from '../src/game/index.ts';
import { goalDeltaLines, goalNotices, goalsSection, MAX_GOALS, parseGoals, reservationsOf, type GoalEntry } from '../tools/play/goals.ts';
import { clearPlan, readPlan, setPlan, writePlan, type PlanFile } from '../tools/play/plan.ts';
import { playout, yieldToRunner } from './helpers/playout.ts';

const d = GAME_DATA;

/** 乱択プレイアウトの局面を間引いて集める（盤面のある局面だけ）。 */
const sample = (players: number, seed: number, every: number): GameState[] => {
  const { moves } = playout(players, seed, 5000);
  const out: GameState[] = [];
  for (let i = 0; i <= moves.length; i += every) {
    const s = replay({ playerCount: players }, seed, moves.slice(0, i));
    if (s.players.every((p) => p.boardId !== null)) out.push(s);
  }
  return out;
};

let cached: GameState[] | null = null;
const states = (): GameState[] =>
  (cached ??= [...sample(3, 71, 37), ...sample(3, 72, 41), ...sample(4, 73, 43)]);

const clone = (s: GameState): GameState => structuredClone(s);

/** 計画都市カードの形を、回転（鏡像なし）と平行移動で写した配置の鍵の集合（19-1-6）。 */
const legalKeys = (cardId: string): Set<string> => {
  const card = d.plannedCityCards.find((c) => c.id === cardId);
  const keys = new Set<string>();
  if (card === undefined) return keys;
  for (let rot = 0; rot < 6; rot += 1) {
    for (const anchor of CELL_IDS) {
      const first = card.slots[0];
      if (first === undefined) continue;
      const o = rotateAxial(first, rot);
      const at = getCell(anchor).axial;
      const cells: string[] = [];
      let ok = true;
      for (const slot of card.slots) {
        const r = rotateAxial(slot, rot);
        const c = cellAtAxial({ q: r.q - o.q + at.q, r: r.r - o.r + at.r });
        if (c === undefined) {
          ok = false;
          break;
        }
        cells.push(`${c.id}:${slot.terrain ?? '*'}:${slot.building ?? '*'}`);
      }
      if (ok) keys.add(cells.sort().join(','));
    }
  }
  return keys;
};

/** 当てはめの足りないものをすべて満たした写し（土地は指定の種類か印刷の地形、建物は指定の種類か残りのある種類）。 */
const fulfil = (state: GameState, seat: number, fit: queries.GoalFit): GameState => {
  const s = clone(state);
  const p = s.players[seat];
  if (p === undefined) return s;
  for (const slot of fit.placement.slots) {
    const cell = slot.cell as CellId;
    if (slot.status === 'needLand') p.land[cell] = slot.terrain ?? 'plains';
    if (slot.status !== 'done' && fit.placement.kind === 'planned') {
      const b: Building = slot.building ?? BUILDINGS.find((x) => remainingBuildingStock(d, p, x) > 0) ?? 'house';
      p.buildings[cell] = b;
    }
  }
  return s;
};

describe('計画都市の進み具合（指示書 2026-12-09 2-1）', () => {
  it('足りない数0の当てはめがあることと plannedCityMatches が一致し、鏡像・指定と違う建物を含む当てはめを返さず、決定的である', async () => {
    // rules.md v0.8 13-2、19-1-6（回転は可、鏡像は不可）
    await yieldToRunner();
    for (const state of states()) {
      for (const player of state.players) {
        const progress = queries.plannedCityProgress(state, d, player.index);
        expect(queries.plannedCityProgress(state, d, player.index)).toEqual(progress);
        for (const p of progress) {
          const card = d.plannedCityCards.find((c) => c.id === p.card);
          if (card === undefined) throw new Error(p.card);
          expect(p.fits[0]?.placement.steps === 0).toBe(plannedCityMatches(card, player));
          expect(p.fits.length).toBeLessThanOrEqual(3);
          const keys = legalKeys(p.card);
          for (const f of p.fits) {
            expect(keys.has(f.slots.map((s) => `${s.cell}:${s.terrain ?? '*'}:${s.building ?? '*'}`).sort().join(','))).toBe(true);
            for (const s of f.placement.slots) {
              const b = player.buildings[s.cell];
              if (b !== undefined) {
                expect(s.status).toBe('done');
                if (s.building !== null) expect(b).toBe(s.building);
              }
              const land = player.land[s.cell];
              if (land !== undefined && s.terrain !== null) expect(land).toBe(s.terrain);
            }
          }
          for (let i = 1; i < p.fits.length; i += 1) expect((p.fits[i]?.placement.steps ?? 0) >= (p.fits[i - 1]?.placement.steps ?? 0)).toBe(true);
        }
      }
    }
  }, 300_000);

  it('いちばん近い当てはめの足りないものをすべて満たした局面では、そのカードを宣言できる', async () => {
    // rules.md v0.8 13-3（宣言）、19-1-6
    await yieldToRunner();
    let checked = 0;
    for (const state of states()) {
      for (const player of state.players) {
        for (const p of queries.plannedCityProgress(state, d, player.index)) {
          const fit = p.fits[0];
          if (fit === undefined || p.ifNow === null) continue;
          const after = fulfil(state, player.index, fit);
          const card = d.plannedCityCards.find((c) => c.id === p.card);
          if (card === undefined) continue;
          const q = after.players[player.index];
          if (q === undefined) continue;
          expect(plannedCityMatches(card, q)).toBe(true);
          expect(declarablePlannedCities(after, d, q)).toContain(p.card);
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  }, 300_000);
});

describe('自然公園の進み具合（指示書 2026-12-09 2-1）', () => {
  it('いまの点と数えているセットの合計が natureParkScore と一致し、あと1枚の置き方・当てはめを満たすとその分だけ増え、数えているマスに建てると下がる', async () => {
    // rules.md v0.8 14-3-1〜14-3-4、19-4-8
    await yieldToRunner();
    let built = 0;
    for (const state of states()) {
      for (const player of state.players) {
        const park = queries.natureParkProgress(state, d, player.index);
        if (park === null) continue;
        const score = natureParkScore(d, player);
        expect(park.score).toBe(score);
        expect(park.sets.reduce((sum, s) => sum + (s.counted === null ? 0 : s.points), 0)).toBe(score);
        for (const t of park.oneTile) {
          expect(natureParkScore(d, { ...player, land: { ...player.land, [t.cell]: t.terrain } }) - score).toBe(t.gain);
          expect(t.gain).toBeGreaterThan(0);
        }
        for (const s of park.sets) {
          for (const f of s.fits) {
            const after = fulfil(state, player.index, f).players[player.index];
            if (after !== undefined) expect(natureParkScore(d, after) - score).toBe(f.gain);
          }
          for (const cell of s.counted ?? []) {
            const now = natureParkScore(d, { ...player, buildings: { ...player.buildings, [cell]: 'house' } });
            if (s.fragile.includes(cell)) {
              expect(now).toBeLessThan(score);
              built += 1;
            } else expect(now).toBe(score);
          }
        }
      }
    }
    expect(built).toBeGreaterThan(0);
  }, 300_000);
});

/** 計画都市の当てはめで、足りないものがある最初の候補（登録の検査に使う）。 */
const findCandidate = (): { state: GameState; seat: number; progress: queries.PlannedCityProgress } => {
  for (const state of states()) {
    for (const player of state.players) {
      const p = queries.plannedCityProgress(state, d, player.index).find((x) => x.ifNow !== null && !x.private && (x.fits[0]?.placement.steps ?? 0) >= 2 && x.fits[0]?.placement.slots.some((s) => s.status === 'needBuilding'));
      if (p !== undefined) return { state, seat: player.index, progress: p };
    }
  }
  throw new Error('候補がない');
};

describe('全体の目標の登録（指示書 2026-12-09 2-2）', () => {
  it('--goal の登録・一覧・消去。--set・--clear では消えない。知らない書き方・番号は書ける形を添えて失敗し、最大3件', () => {
    const { state, seat, progress } = findCandidate();
    const goals = parseGoals(`${progress.card}#1`, state, seat);
    expect(goals).toHaveLength(1);
    expect(goals[0]?.slots).toEqual(progress.fits[0]?.slots);
    expect(() => parseGoals('PC99#1', state, seat)).toThrow(/書ける形/);
    expect(() => parseGoals(`${progress.card}#9`, state, seat)).toThrow(/当てはめの番号がない/);
    expect(() => parseGoals('xyz', state, seat)).toThrow(/書ける形/);
    // 1件でも誤りがあれば全件を登録せず、そのことを出す。数えている組は #1 だけ（ゲーム27 P1）
    expect(() => parseGoals(`${progress.card}#1,xyz`, state, seat)).toThrow(/ほかの件も登録しなかった/);
    const counted = states().flatMap((st) => st.players.map((p) => ({ st, p: p.index, set: queries.natureParkProgress(st, d, p.index)?.sets.find((x) => x.counted !== null) }))).find((x) => x.set !== undefined);
    const cs = counted?.set;
    if (counted !== undefined && cs !== undefined) expect(() => parseGoals(`park:${cs.set}#2`, counted.st, counted.p)).toThrow(/もう数えている/);
    expect(() => parseGoals(Array.from({ length: MAX_GOALS + 1 }, () => `${progress.card}#1`).join(','), state, seat)).toThrow(/3 件まで/);
    const dir = mkdtempSync(join(tmpdir(), 'goals-'));
    const file = join(dir, 'plan-P0.json');
    const plan: PlanFile = { ...readPlan(file), goals };
    writePlan(file, plan);
    expect(readPlan(file).goals).toEqual(goals);
    expect(setPlan(state, readPlan(file), ['bonus:6'], seat).goals).toEqual(goals);
    expect(clearPlan(readPlan(file)).goals).toEqual(goals);
  });
});

describe('目標の知らせ（指示書 2026-12-09 2-3）', () => {
  it('進んだ・他の席が達成した・崩れた・達成できる、がそれぞれ最初の出力に出て次の出力には出ない。3行まで', () => {
    const { state, seat, progress } = findCandidate();
    const goals = parseGoals(`${progress.card}#1`, state, seat);
    const fit = progress.fits[0];
    if (fit === undefined) throw new Error('fit');
    const need = fit.placement.slots.find((s) => s.status === 'needBuilding');
    if (need === undefined) throw new Error('need');
    // 進んだ
    const advanced = clone(state);
    const p = advanced.players[seat];
    if (p === undefined) throw new Error('player');
    p.buildings[need.cell] = need.building ?? 'house';
    const first = goalNotices(advanced, seat, goals);
    expect(first.lines.some((l) => /あと\d+→\d+/.test(l))).toBe(true);
    expect(goalNotices(advanced, seat, first.goals).lines).toEqual([]);
    // 他の席が先に達成した
    const other = state.players.find((x) => x.index !== seat)?.index ?? 0;
    const claimed = clone(advanced);
    claimed.plannedCityClaims[progress.card] = [other];
    const second = goalNotices(claimed, seat, first.goals);
    expect(second.lines.some((l) => l.includes(`P${other} が1位で達成`))).toBe(true);
    expect(goalNotices(claimed, seat, second.goals).lines).toEqual([]);
    // 崩れた（予約のマスに違う建物）
    const wrong = BUILDINGS.find((b) => b !== need.building) ?? 'house';
    const target = fit.placement.slots.find((s) => s.status === 'needBuilding' && s.cell !== need.cell && s.building !== null) ?? null;
    const broken = clone(advanced);
    const bp = broken.players[seat];
    if (bp === undefined) throw new Error('player');
    if (target !== null) bp.buildings[target.cell] = BUILDINGS.find((b) => b !== target.building) ?? 'house';
    else bp.buildings[need.cell] = need.building === null ? 'house' : wrong;
    const brokenGoals = need.building === null && target === null ? null : goalNotices(broken, seat, first.goals);
    if (brokenGoals !== null) {
      expect(brokenGoals.lines.some((l) => l.includes('崩れた'))).toBe(true);
      expect(goalNotices(broken, seat, brokenGoals.goals).lines).toEqual([]);
    }
    // 達成できる
    const done = fulfil(state, seat, fit);
    const third = goalNotices(done, seat, goals);
    expect(third.lines.some((l) => l.includes('宣言できる'))).toBe(true);
    expect(goalNotices(done, seat, third.goals).lines).toEqual([]);
    expect(third.lines.length).toBeLessThanOrEqual(3);
    // 自分が宣言して達成したら、知らせて登録から外す（ゲーム21の観察）
    const declared = clone(done);
    declared.plannedCityClaims[progress.card] = [seat];
    const fourth = goalNotices(declared, seat, third.goals);
    expect(fourth.lines).toContain(`目標：${progress.card} を1位で達成した。登録から外した（次は show --only goals）`);
    expect(fourth.goals).toEqual([]);
    // 3件の目標が同時に変わっても3行まで
    const many = [...goals, ...goals, ...goals].map((g, i) => ({ ...g, id: `${g.id}-${i}` }));
    expect(goalNotices(claimed, seat, many).lines.length).toBeLessThanOrEqual(3);
  });
});

/** 建設の選択待ちの局面（乱択プレイアウトを1手ずつ進めて集める）。 */
const buildStates = (): GameState[] => {
  const out: GameState[] = [];
  for (const [players, seed] of [
    [3, 81],
    [3, 82],
  ] as const) {
    const { moves } = playout(players, seed, 5000);
    let s = replay({ playerCount: players }, seed, []);
    for (const m of moves) {
      const top = s.stack[s.stack.length - 1];
      if (top?.t === 'build') out.push(s);
      s = applyMove(s, m, d);
    }
  }
  return out;
};

describe('予約の注意 goalBreak（指示書 2026-12-09 2-4）', () => {
  it('予約と違う建物の選択肢に出て、予約どおりの選択肢には出ない。自然公園の注意と重なれば1行。注意は5行まで', async () => {
    // rules.md v0.8 5-1（建設）、14-3（自然公園）
    await yieldToRunner();
    let seen = 0;
    let merged = 0;
    for (const state of buildStates()) {
      const top = state.stack[state.stack.length - 1];
      if (top === undefined || top.t !== 'build' || !('player' in top)) continue;
      const seat = top.player;
      const builds = getOptions(state, d).filter((o) => o.id.startsWith('build:'));
      const first = builds[0];
      if (first === undefined) continue;
      const [, building, cell] = first.id.split(':') as [string, Building, string];
      const reserved: Reservation = { seat, goal: 'PC01', kind: 'planned', cell, terrain: null, building };
      const items = pitfalls(state, d, [reserved]);
      const gb = items.filter((p) => p.kind === 'goalBreak' || (p.kind === 'natureBreak' && p.text.includes('予約')));
      const others = builds.filter((o) => o.id.endsWith(`:${cell}`) && o.id !== first.id).map((o) => o.id);
      for (const id of others) expect(gb.some((p) => p.options.includes(id))).toBe(true);
      // 予約どおりの選択肢には goalBreak を出さない（自然公園の注意に予約の文がまとまった行は、自然公園の注意として出ている）。
      expect(items.some((p) => p.kind === 'goalBreak' && p.options.includes(first.id))).toBe(false);
      expect(pitfallLines(items).length).toBeLessThanOrEqual(5);
      if (others.length > 0) seen += 1;
      // 自然公園の注意と重なるとき：数えているマスを公園の予約にすると、1行にまとまる
      const nature = pitfalls(state, d).find((p) => p.kind === 'natureBreak');
      if (nature !== undefined) {
        const id = nature.options[0] ?? '';
        const c = id.split(':')[2] ?? '';
        const withPark = pitfalls(state, d, [{ seat, goal: '公園の組1', kind: 'park', cell: c, terrain: null, building: null }]);
        expect(withPark.filter((p) => p.kind === 'goalBreak' && p.options.includes(id))).toHaveLength(0);
        expect(withPark.some((p) => p.kind === 'natureBreak' && p.text.includes('公園の組1 の予約'))).toBe(true);
        merged += 1;
      }
    }
    expect(seen).toBeGreaterThan(0);
    expect(merged).toBeGreaterThan(0);
  }, 300_000);
});

describe('下見の目標の行（指示書 2026-12-09 2-4）', () => {
  it('登録した目標の足りない数の前後が、適用した前後の値と一致する', () => {
    const { state, seat, progress } = findCandidate();
    const goals: GoalEntry[] = parseGoals(`${progress.card}#1`, state, seat);
    const slots = goals[0]?.slots ?? [];
    const before = queries.plannedFitAt(d, state.players[seat] ?? state.players[0]!, slots);
    const after = fulfil(state, seat, progress.fits[0]!);
    const now = queries.plannedFitAt(d, after.players[seat] ?? after.players[0]!, slots);
    if (typeof before === 'string' || typeof now === 'string') throw new Error('fit');
    expect(goalDeltaLines(state, after, seat, goals)).toEqual([`目標：${progress.card} あと${before.steps}→${now.steps}`]);
    expect(goalDeltaLines(state, state, seat, goals)).toEqual([]);
  });

  it('実際の選択肢を適用した前後でも一致する（建設の選択肢）', async () => {
    await yieldToRunner();
    let checked = 0;
    for (const state of states()) {
      const seat = decider(state);
      if (seat === null) continue;
      for (const p of queries.plannedCityProgress(state, d, seat)) {
        const fit = p.fits[0];
        if (fit === undefined || p.ifNow === null || fit.placement.steps === 0) continue;
        const goals = parseGoals(`${p.card}#1`, state, seat);
        for (const o of getOptions(state, d).filter((x) => x.id.startsWith('build:') || x.id.startsWith('tile:'))) {
          const next = applyMove(state, o.id, d);
          const a = queries.plannedFitAt(d, state.players[seat]!, fit.slots);
          const b = queries.plannedFitAt(d, next.players[seat]!, fit.slots);
          const lines = goalDeltaLines(state, next, seat, goals);
          if (typeof a === 'string' || (next.plannedCityClaims[p.card] ?? []).includes(seat)) continue;
          if (typeof b === 'string') expect(lines[0]).toContain('崩れる');
          else if (a.steps !== b.steps) expect(lines).toEqual([`目標：${p.card} あと${a.steps}→${b.steps}`]);
          else expect(lines).toEqual([]);
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  }, 300_000);
});

describe('show --only goals（指示書 2026-12-09 2-2・3）', () => {
  it('30行以内で、視点以外の手札のカード番号と名前・山札の順序を出さない', async () => {
    await yieldToRunner();
    for (const state of states()) {
      for (const player of state.players) {
        const goals = reservationsOf(state, player.index, []);
        expect(goals).toEqual([]);
        const lines = goalsSection(state, player.index, [], false);
        expect(lines.length).toBeLessThanOrEqual(30);
        const text = lines.join('\n');
        const own = new Set([...player.hand, ...state.players.flatMap((p) => p.played), ...state.civDiscard]);
        for (const other of state.players.filter((p) => p.index !== player.index)) {
          for (const id of other.hand.filter((c) => !own.has(c))) {
            const name = d.civilizationCards.find((c) => c.id === id)?.name ?? id;
            expect(text).not.toContain(`「${name}」`);
          }
        }
        const top = state.civDeck.slice(0, 3).map((id) => d.civilizationCards.find((c) => c.id === id)?.name ?? id);
        if (top.length === 3) expect(top.every((n) => text.includes(n))).toBe(false);
      }
    }
  }, 300_000);
});

describe('自然公園の組の出し方（ゲーム24〜26の要望）', () => {
  it('組の定義（種類と形）がカードと一致し、あと1枚の置き方に新しく数える組を添え、重ならない当てはめは組の点がそのまま増える', async () => {
    // rules.md v0.8 14-3-1〜14-3-4（同じ組は1つだけ数え、組どうしは土地を共有しない）、19-1-5（回転は可・鏡像は不可）
    await yieldToRunner();
    let alone = 0;
    let labelled = 0;
    for (const state of states()) {
      for (const player of state.players) {
        const park = queries.natureParkProgress(state, d, player.index);
        if (park === null) continue;
        const card = d.natureParkCards.find((c) => c.id === park.card);
        const before = park.sets.map((s) => s.counted);
        for (const s of park.sets) {
          const def = card?.sets[s.set - 1]?.cells ?? [];
          expect(s.terrains).toEqual(def.map((c) => c.terrain));
          if (def.length === 2) expect(s.shape).toBe('line');
          for (const f of s.fits) {
            expect(f.alone).toBe(s.counted === null && f.gain >= s.points);
            if (f.alone) alone += 1;
          }
        }
        for (const t of park.oneTile) {
          const after = queries.natureParkProgress({ ...state, players: state.players.map((p) => (p.index === player.index ? { ...p, land: { ...p.land, [t.cell]: t.terrain } } : p)) }, d, player.index);
          const newly = (after?.sets ?? []).filter((x) => x.counted !== null && before[x.set - 1] === null).map((x) => x.set);
          expect(t.sets).toEqual(newly);
          labelled += t.sets.length;
        }
      }
    }
    expect(alone).toBeGreaterThan(0);
    expect(labelled).toBeGreaterThan(0);
  }, 300_000);

  it('show --only goals に組の定義を出す', () => {
    // rules.md v0.8 14-3-1
    const state = states().find((s) => queries.natureParkProgress(s, d, 0) !== null);
    if (state === undefined) throw new Error('局面がない');
    const text = goalsSection(state, 0, [], false).join('\n');
    expect(text).toMatch(/組1 2枚\d+点［[^］]+の直線］/);
    expect(text).toContain('鏡像は不可');
  });

  it('登録した組が別の土地で数えられているときは「崩れた」と出さず、登録をその土地に移す', () => {
    // rules.md v0.8 14-3-2（数えるのは得点が最大になる割り当て）。ゲーム26 P3 の報告
    for (const state of states()) {
      for (const player of state.players) {
        const set = queries.natureParkProgress(state, d, player.index)?.sets.find((s) => s.counted !== null);
        if (set === undefined || set.counted === null) continue;
        const [first, ...rest] = set.counted;
        if (first === undefined) continue;
        const actual = player.land[first];
        const wrong = (['forest', 'water', 'mountain', 'plains'] as const).find((t) => t !== actual) ?? 'forest';
        const slots = [{ cell: first, terrain: wrong, building: null }, ...rest.map((cell) => ({ cell, terrain: player.land[cell] ?? null, building: null }))];
        const goal: GoalEntry = { id: `park:${set.set}#1`, kind: 'park', card: 'x', set: set.set, slots, memo: { missing: 0, cells: {}, claims: [], others: {}, declarable: false, score: 0 } };
        const { lines, goals } = goalNotices(state, player.index, [goal]);
        expect(lines.some((l) => l.includes('崩れた'))).toBe(false);
        expect(lines.some((l) => l.includes('で数えている'))).toBe(true);
        expect(goals[0]?.slots.map((s) => s.cell)).toEqual(set.counted);
        return;
      }
    }
    throw new Error('数えている組のある局面がない');
  });
});
