// ラウンドをまたぐ目標の進み具合（指示書 2026-12-09 長期目標 2-1、decisions.md 3-11）。
// 計画都市カードと自然公園のセットについて、盤面のどこに形を作れるか（当てはめ）と、足りないものの数を返す。
// 形の写し方と配置の評価は prospect.ts（plannedCityProspect・natureParkProspect、ユーザー決定 2026-11-15）を使い、
// 達成と得点の判定は planned.ts（plannedCityMatches・natureParkScore）と同じ部品で行う。ここでルールを計算しない。
// 出すのは事実と「いちばん近い当てはめ」の印までで、どの目標を狙うべきかは出さない（ユーザー決定 2026-12-09）。
// 局面を変えず、乱数を消費しない。

import { CELL_IDS, type CellId } from './board.ts';
import { placeableCells } from './core.ts';
import { declarablePlannedCities, natureParkAssignment, natureParkScore, plannedCityRemaining } from './planned.ts';
import { natureParkProspect, parkFitAt, plannedCityProspect, type FitSlot, type ProspectPlacement } from './prospect.ts';
import { TERRAINS, type GameData, type Terrain } from '../data/types.ts';
import type { GameState, PlayerState } from './types.ts';

/** 候補として返す当てはめの数（近い順）。 */
export const GOAL_FIT_LIMIT = 3;

/** 当てはめ1つ。number は近い順の番号（1始まり、1が「いちばん近い」）。 */
export type GoalFit = {
  readonly number: number;
  /** 登録に使うマスと条件。 */
  readonly slots: readonly FitSlot[];
  readonly placement: ProspectPlacement;
};

export type PlannedCityProgress = {
  readonly card: string;
  /** デザイナーの専用のカード。 */
  readonly private: boolean;
  /** 達成した席（先着順）。 */
  readonly claims: readonly number[];
  readonly selfClaimed: boolean;
  /** いま達成したときの順位と点。自分が達成済み・上限まで達成されたなら null。 */
  readonly ifNow: { readonly rank: number; readonly points: number } | null;
  /** いま宣言できる（形がある・順位が残っている）。 */
  readonly declarable: boolean;
  /** 近い順の当てはめ（最大 GOAL_FIT_LIMIT 件）。 */
  readonly fits: readonly GoalFit[];
  /** 満たしうる当てはめの数。 */
  readonly fitCount: number;
  /** 他の席の、いちばん近い当てはめの足りない数（達成済みなら順位、当てはめがなければ missing は null）。専用のカードでは空。 */
  readonly others: readonly { readonly seat: number; readonly rank: number | null; readonly missing: number | null }[];
};

export type ParkFit = GoalFit & {
  /** その当てはめを満たしたときの自然公園の得点の増え方（最大の割り当てでの合計の差）。 */
  readonly gain: number;
  /** ほかの組と土地を共有せず、組の点がそのまま増える当てはめ（gain が組の点以上）。近い順の候補に入らないときも1件足す（ゲーム26の要望）。 */
  readonly alone: boolean;
};

/** 自然公園のセットの形（ゲーム24〜26の要望）。直線・三角（3枚が互いに隣り合う）・折れ（それ以外）。 */
export type ParkShape = 'line' | 'triangle' | 'bent';

export type ParkSetProgress = {
  /** カードの中のセットの番号（1始まり）。 */
  readonly set: number;
  readonly size: number;
  readonly points: number;
  /** カードに書かれた土地の種類（カードの順）と形。 */
  readonly terrains: readonly Terrain[];
  readonly shape: ParkShape;
  /** いまの最大の割り当てで数えられているマス。数えられていなければ null。 */
  readonly counted: readonly CellId[] | null;
  /** 数えられているマスのうち、建てると自然公園の得点が下がるマス（別の配置で埋め合わせられないマス）。 */
  readonly fragile: readonly CellId[];
  /** 当てはめの候補。数えられているセットは、その配置1つだけ（足りない数0）。 */
  readonly fits: readonly ParkFit[];
  readonly fitCount: number;
};

export type NatureParkProgress = {
  readonly card: string;
  /** いまの自然公園の得点（natureParkScore と同じ）。 */
  readonly score: number;
  readonly sets: readonly ParkSetProgress[];
  /** 土地タイルを1枚置くと得点が増えるマスと種類（いま置けるマスに限る、増え方の大きい順に最大3件）。 */
  readonly oneTile: readonly { readonly cell: CellId; readonly terrain: Terrain; readonly gain: number; readonly sets: readonly number[] }[];
};

const CELL_INDEX = new Map(CELL_IDS.map((id, i) => [id, i]));

/** 盤面の端（A1）から読んだ順の並べ替えの鍵：配置のマスを読む順に並べた番号の列。 */
const boardKey = (p: ProspectPlacement): number[] => p.slots.map((s) => CELL_INDEX.get(s.cell) ?? 0).sort((a, b) => a - b);

const compareKeys = (a: readonly number[], b: readonly number[]): number => {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x - y;
  }
  return a.length - b.length;
};

/**
 * 近さの順：足りないもの（土地タイル＋建物＋つなぐ土地タイル）が少ない順、同数なら地形と違う種類の土地タイルが少ない順、
 * それも同じなら盤面の端から読んだ順（決定的にする）。
 */
const byNearness = (a: ProspectPlacement, b: ProspectPlacement): number =>
  a.steps - b.steps || a.mismatches - b.mismatches || compareKeys(boardKey(a), boardKey(b));

const slotsOf = (p: ProspectPlacement): FitSlot[] => p.slots.map((s) => ({ cell: s.cell, terrain: s.terrain, building: s.building }));

const hasBoard = (player: PlayerState | undefined): player is PlayerState => player !== undefined && player.boardId !== null;

/** 視点の席が当てはめを考える計画都市：場の公開分と、自分の専用分。 */
const cardsFor = (state: GameState, player: PlayerState): { id: string; private: boolean }[] => [
  ...state.plannedCityRevealed.map((id) => ({ id, private: false })),
  ...player.privatePlannedCities.map((id) => ({ id, private: true })),
];

/** いちばん近い当てはめの足りない数。当てはめがなければ null。 */
const nearestMissing = (d: GameData, player: PlayerState, cardId: string): number | null => {
  const card = d.plannedCityCards.find((c) => c.id === cardId);
  if (card === undefined || !hasBoard(player)) return null;
  const all = plannedCityProspect(d, player, card, Number.MAX_SAFE_INTEGER).placements;
  return all.reduce<number | null>((min, p) => (min === null || p.steps < min ? p.steps : min), null);
};

/** 計画都市の進み具合（指示書 2026-12-09 2-1）。盤面がまだない（ドラフトの前）なら空。 */
export const plannedCityProgress = (state: GameState, d: GameData, seat: number): PlannedCityProgress[] => {
  const player = state.players[seat];
  if (!hasBoard(player)) return [];
  const declarable = new Set(declarablePlannedCities(state, d, player));
  return cardsFor(state, player).flatMap(({ id, private: own }) => {
    const card = d.plannedCityCards.find((c) => c.id === id);
    if (card === undefined) return [];
    const claims = state.plannedCityClaims[id] ?? [];
    const selfClaimed = claims.includes(seat);
    const table = d.params.scoring.plannedCityPointsByRank;
    const next = own ? { rank: 1, points: table[0] ?? 0 } : (plannedCityRemaining(state, id, d)[0] ?? null);
    const all = [...plannedCityProspect(d, player, card, Number.MAX_SAFE_INTEGER).placements].sort(byNearness);
    const fits = all.slice(0, GOAL_FIT_LIMIT).map((placement, i) => ({ number: i + 1, slots: slotsOf(placement), placement }));
    const others = own
      ? []
      : state.players
          .filter((p) => p.index !== seat)
          .map((p) => {
            const at = claims.indexOf(p.index);
            return { seat: p.index, rank: at < 0 ? null : at + 1, missing: at < 0 ? nearestMissing(d, p, id) : 0 };
          });
    return [{ card: id, private: own, claims, selfClaimed, ifNow: selfClaimed ? null : next, declarable: declarable.has(id), fits, fitCount: all.length, others }];
  });
};

/** 土地タイルを足した写しの自然公園の得点（得点の増え方を求めるため。局面は変えない）。 */
const scoreWith = (d: GameData, player: PlayerState, tiles: readonly { cell: CellId; terrain: Terrain }[]): number => {
  const land = { ...player.land };
  for (const t of tiles) land[t.cell] = t.terrain;
  return natureParkScore(d, { ...player, land });
};

/** ほかの組と重ならない当てはめを探すときに得点を数え直す上限（近い順にこの数まで）。 */
const ALONE_SEARCH_LIMIT = 200;

/** セットの形。アキシャル座標で q・r・q+r のどれかがそろえば直線、3枚が互いに隣り合えば三角。 */
const shapeOf = (cells: readonly { q: number; r: number }[]): ParkShape => {
  const same = (f: (c: { q: number; r: number }) => number): boolean => cells.every((c) => f(c) === f(cells[0] ?? c));
  if (cells.length <= 2 || same((c) => c.q) || same((c) => c.r) || same((c) => c.q + c.r)) return 'line';
  const adjacent = (a: { q: number; r: number }, b: { q: number; r: number }): boolean => {
    const dq = a.q - b.q;
    const dr = a.r - b.r;
    return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr)) === 1;
  };
  if (cells.length === 3 && cells.every((a, i) => cells.every((b, j) => i === j || adjacent(a, b)))) return 'triangle';
  return 'bent';
};

/** 土地タイルを足した写しで新しく数えられるセットの番号（1始まり）。 */
const newlyCounted = (d: GameData, player: PlayerState, before: readonly (readonly CellId[] | null)[], tiles: readonly { cell: CellId; terrain: Terrain }[]): number[] => {
  const land = { ...player.land };
  for (const t of tiles) land[t.cell] = t.terrain;
  const after = natureParkAssignment(d, { ...player, land }).chosen;
  return after.flatMap((c, i) => (c !== null && (before[i] ?? null) === null ? [i + 1] : []));
};

/** 自然公園の進み具合（指示書 2026-12-09 2-1）。自然公園カードがない・盤面がまだないなら null。 */
export const natureParkProgress = (state: GameState, d: GameData, seat: number): NatureParkProgress | null => {
  const player = state.players[seat];
  if (!hasBoard(player)) return null;
  const card = d.natureParkCards.find((c) => c.id === player.natureParkCard);
  if (card === undefined) return null;
  const assignment = natureParkAssignment(d, player);
  const score = assignment.total;
  const prospect = natureParkProspect(d, player, card, Number.MAX_SAFE_INTEGER);
  const sets = prospect.sets.map((s): ParkSetProgress => {
    const counted = assignment.chosen[s.index] ?? null;
    const def = card.sets[s.index]?.cells ?? [];
    const terrains = def.map((c) => c.terrain);
    const shape = shapeOf(def);
    if (counted !== null) {
      const set = card.sets[s.index];
      const slots: FitSlot[] = counted.map((cell) => ({ cell, terrain: player.land[cell] ?? null, building: null }));
      const placement = parkFitAt(d, player, slots);
      const fits = typeof placement === 'string' || set === undefined ? [] : [{ number: 1, slots, placement, gain: 0, alone: false }];
      const fragile = counted.filter((cell) => natureParkScore(d, { ...player, buildings: { ...player.buildings, [cell]: 'house' } }) < score);
      return { set: s.index + 1, size: s.size, points: s.points, terrains, shape, counted, fragile, fits, fitCount: fits.length };
    }
    const all = [...s.placements].sort(byNearness);
    const fitOf = (placement: ProspectPlacement, i: number): ParkFit => {
      const gain = scoreWith(d, player, placement.slots.filter((x) => x.status === 'needLand').map((x) => ({ cell: x.cell, terrain: x.terrain ?? 'forest' }))) - score;
      return { number: i + 1, slots: slotsOf(placement), placement, gain, alone: gain >= s.points };
    };
    const fits = all.slice(0, GOAL_FIT_LIMIT).map(fitOf);
    if (!fits.some((f) => f.alone)) {
      // 近い順の候補がどれもほかの組と土地を共有するときは、重ならない当てはめのうちいちばん近いものを1件足す（番号は近い順の通し番号）。
      for (let i = GOAL_FIT_LIMIT; i < Math.min(all.length, ALONE_SEARCH_LIMIT); i += 1) {
        const placement = all[i];
        if (placement === undefined) break;
        const f = fitOf(placement, i);
        if (f.alone) {
          fits.push(f);
          break;
        }
      }
    }
    return { set: s.index + 1, size: s.size, points: s.points, terrains, shape, counted: null, fragile: [], fits, fitCount: all.length };
  });
  const oneTile = placeableCells(player)
    .flatMap((cell) => TERRAINS.map((terrain) => ({ cell, terrain, gain: scoreWith(d, player, [{ cell, terrain }]) - score })))
    .filter((t) => t.gain > 0)
    .sort((a, b) => b.gain - a.gain || (CELL_INDEX.get(a.cell) ?? 0) - (CELL_INDEX.get(b.cell) ?? 0) || TERRAINS.indexOf(a.terrain) - TERRAINS.indexOf(b.terrain))
    .slice(0, GOAL_FIT_LIMIT)
    .map((t) => ({ ...t, sets: newlyCounted(d, player, assignment.chosen, [t]) }));
  return { card: card.id, score, sets, oneTile };
};
