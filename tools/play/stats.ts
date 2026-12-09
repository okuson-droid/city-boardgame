// 記録から席ごと・ラウンドごとの指標を出す（指示書 2026-12-08 知見の台帳 5-1）。分析役が台帳の項目を記録の数値で
// 確かめるための道具である。記録を先頭から再生し、値はすべて src/game/ の公開窓口と queries から得る。道具の側で得点や
// 合法性を計算しない。分析用のため視点の制限はないが、山札の順序は出さない。
//
// 「ラウンド終了時」は、そのラウンドの最後の選択の直前の局面ではなく、ラウンドを進める選択（またはゲームを終える選択）を
// 適用する直前の局面とする。襲撃の宣言を含むそのラウンドの選択はすべて済んでおり、次のラウンドの収入はまだ入っていない。

import { BUILDINGS, type Building } from '../../src/data/types.ts';
import { GAME_DATA, type GameData } from '../../src/data/index.ts';
import {
  applyMove,
  canonicalMoveId,
  createGame,
  finalScores,
  getOptions,
  projectedScores,
  queries,
  type GameEvent,
  type GameState,
} from '../../src/game/index.ts';
import type { PlayRecord } from './record.ts';

export type RoundSnapshot = {
  readonly round: number;
  readonly regularWorkers: number;
  readonly regularCap: number;
  readonly tempWorkers: number;
  readonly buildings: Readonly<Record<Building, number>>;
  readonly land: number;
  readonly freeLand: number;
  readonly infra: number;
  readonly military: number;
  readonly gold: number;
  readonly materials: number;
  readonly goldProduction: number;
  readonly materialProduction: number;
  readonly played: number;
  readonly hand: number;
  readonly specialCitizens: readonly string[];
  readonly plannedCities: readonly string[];
  readonly scoreTrack: number;
  readonly projected: number;
  /** そのラウンドの最初の3手のアクション（"action.tier"）。 */
  readonly firstActions: readonly string[];
  /** そのラウンドに使ったアクションスペース（使った順）。 */
  readonly spaces: readonly string[];
  /** そのラウンドに使ったキャラクター・特別な市民カードの専用スペース（"char:designer#2" の形、使った順）。 */
  readonly dedicatedSpaces: readonly string[];
  /** パスした順（1始まり）。パスしていなければ null。 */
  readonly passRank: number | null;
  /** ラウンド終了時に持っているボーナスタイル（パス時に取ったもの。第5ラウンドは返却しない）。 */
  readonly bonusTile: number | null;
  readonly raid: { readonly result: string; readonly declared: string } | null;
  /** 襲撃カードから得た点（防衛・撃退の報酬）。 */
  readonly raidPoints: number;
};

export type SeatStats = {
  readonly seat: number;
  readonly character: string | null;
  readonly board: string | null;
  readonly draftBonusTile: number | null;
  readonly rounds: readonly RoundSnapshot[];
  readonly final: {
    readonly total: number;
    readonly rank: number;
    readonly base: number;
    readonly axes: Readonly<Record<string, number>>;
    readonly gold: number;
    readonly materials: number;
    readonly scoreSources: readonly { readonly source: string; readonly axis: string; readonly points: number }[];
  } | null;
};

export type GameStats = {
  readonly seed: number;
  readonly dataVersion: string;
  readonly moves: number;
  readonly replayed: number;
  /** 再生できなかったときの理由。全手を再生できれば null。 */
  readonly stoppedAt: string | null;
  readonly seats: readonly SeatStats[];
};

/** events のうち、round 番目のラウンドの分（そのラウンドの round 事象から次の round 事象の手前まで）。 */
const roundEvents = (events: readonly GameEvent[], round: number): GameEvent[] => {
  const start = events.findIndex((e) => e.type === 'round' && e.round === round);
  if (start < 0) return [];
  const end = events.findIndex((e, i) => i > start && e.type === 'round');
  return events.slice(start, end < 0 ? events.length : end);
};

/**
 * state はラウンドを進める選択の直前の局面、after はその選択の後の局面である。襲撃の処理はラウンドを進める選択の中で
 * 行われることがあるため、そのラウンドの出来事（使ったスペース・襲撃）は after から読む。
 */
const snapshot = (state: GameState, after: GameState, seat: number, d: GameData, dedicatedSpaces: readonly string[] = []): RoundSnapshot => {
  const player = queries.playerOf(state, seat);
  const workers = queries.workerSummary(player, d);
  const buildings = Object.fromEntries(BUILDINGS.map((b) => [b, queries.buildingCount(player, b)])) as Record<Building, number>;
  const onBoard = BUILDINGS.reduce((sum, b) => sum + queries.buildingBreakdown(player, b).board, 0);
  const events = roundEvents(after.events, state.round);
  const mine = events.filter((e) => 'player' in e && e.player === seat);
  const spaces = mine.flatMap((e) => (e.type === 'action' && !e.copied ? [`${e.action}.${e.tier}`] : []));
  const raid = mine.find((e): e is Extract<GameEvent, { type: 'raid' }> => e.type === 'raid');
  const raidPoints = mine.reduce((sum, e) => (e.type === 'score' && e.source.startsWith('raid') ? sum + e.points : sum), 0);
  const passIndex = state.passOrder.indexOf(seat);
  const projection = projectedScores(state, d).scores.find((s) => s.player === seat);
  return {
    round: state.round,
    regularWorkers: workers.regularOwned,
    regularCap: workers.regularCap,
    tempWorkers: player.tempWorkers,
    buildings,
    land: queries.landCount(player),
    freeLand: queries.landCount(player) - onBoard,
    infra: player.infraLevel,
    military: player.militaryLevel,
    gold: player.gold,
    materials: player.materials,
    goldProduction: player.goldProduction,
    materialProduction: player.materialProduction,
    played: player.played.length,
    hand: player.hand.length,
    specialCitizens: [...player.specialCitizens],
    plannedCities: state.events.flatMap((e) => (e.type === 'plannedCity' && e.player === seat ? [e.card] : [])),
    scoreTrack: player.score,
    projected: projection?.total ?? 0,
    firstActions: spaces.slice(0, 3),
    spaces,
    dedicatedSpaces,
    passRank: passIndex < 0 ? null : passIndex + 1,
    bonusTile: player.bonusTile,
    raid: raid === undefined ? null : { result: raid.result, declared: raid.declared },
    raidPoints,
  };
};

/** 記録を再生して指標を集める。再生できない手に当たったら、そこまでの値を返す。 */
export const gameStats = (record: PlayRecord, d: GameData = GAME_DATA): GameStats => {
  const n = record.config.playerCount;
  const rounds: RoundSnapshot[][] = Array.from({ length: n }, () => []);
  let state = createGame(record.config, record.seed, d);
  let replayed = 0;
  let stoppedAt: string | null = null;
  // 専用スペースは出来事に残らないため、選んだ選択肢 ID から数える（K-145 の数え方、ユーザー決定 2026-12-09）。
  let dedicated: string[][] = Array.from({ length: n }, () => []);
  for (const [i, move] of record.moves.entries()) {
    let next: GameState;
    try {
      const id = canonicalMoveId(state, move, d);
      const option = getOptions(state, d).find((o) => o.id === id);
      if (option === undefined) throw new Error(`選択肢にない：${move}`);
      if (id.startsWith('space:')) dedicated[option.player]?.push(id.slice('space:'.length));
      next = applyMove(state, move, d);
    } catch (e) {
      stoppedAt = `${i + 1}手目 ${move}：${e instanceof Error ? e.message : String(e)}`;
      break;
    }
    if (state.phase !== 'draft' && (next.round > state.round || next.phase === 'over')) {
      for (let seat = 0; seat < n; seat += 1) rounds[seat]?.push(snapshot(state, next, seat, d, dedicated[seat]));
      dedicated = Array.from({ length: n }, () => []);
    }
    state = next;
    replayed += 1;
  }
  const over = state.phase === 'over';
  const finals = over ? finalScores(state, d) : [];
  const seats = Array.from({ length: n }, (_, seat): SeatStats => {
    const player = queries.playerOf(state, seat);
    const draftBonus = state.events.find((e) => e.type === 'draft' && e.player === seat && e.kind === 'bonus');
    const f = finals.find((s) => s.player === seat);
    return {
      seat,
      character: player.characterId,
      board: player.boardId,
      draftBonusTile: draftBonus?.type === 'draft' ? Number(draftBonus.id) : null,
      rounds: rounds[seat] ?? [],
      final:
        f === undefined
          ? null
          : {
              total: f.total,
              rank: f.rank,
              base: f.base,
              axes: { ...f.axes },
              gold: player.gold,
              materials: player.materials,
              scoreSources: queries.scoreSources(state, seat, d),
            },
    };
  });
  return { seed: record.seed, dataVersion: record.dataVersion, moves: record.moves.length, replayed, stoppedAt, seats };
};

// ---------------------------------------------------------------------------
// 指標の一覧（ここに足せば表に出る）
// ---------------------------------------------------------------------------

const list = (xs: readonly (string | number)[]): string => (xs.length === 0 ? '-' : xs.join('、'));

const BUILDING_NAMES: Record<Building, string> = {
  shop: '商店',
  workshop: '工房',
  fort: '砦',
  office: '役所',
  university: '大学',
  house: '住宅',
  camp: '野営地',
};

/** ラウンド終了時の指標。表の行の名前と値の取り出し方。 */
export const ROUND_METRICS: readonly { readonly label: string; readonly value: (r: RoundSnapshot) => string }[] = [
  { label: '通常ワーカー/上限', value: (r) => `${r.regularWorkers}/${r.regularCap}` },
  { label: '臨時ワーカー', value: (r) => String(r.tempWorkers) },
  { label: '建物', value: (r) => list(BUILDINGS.filter((b) => r.buildings[b] > 0).map((b) => `${BUILDING_NAMES[b]}${r.buildings[b]}`)) },
  { label: '土地/空き', value: (r) => `${r.land}/${r.freeLand}` },
  { label: 'インフラ・軍事', value: (r) => `${r.infra}・${r.military}` },
  { label: '金・資材', value: (r) => `${r.gold}・${r.materials}` },
  { label: '生産力（金・資材）', value: (r) => `${r.goldProduction}・${r.materialProduction}` },
  { label: '文明カード（プレイ済み/手札）', value: (r) => `${r.played}/${r.hand}` },
  { label: '特別な市民カード', value: (r) => list(r.specialCitizens) },
  { label: '計画都市', value: (r) => list(r.plannedCities) },
  { label: '得点トラック', value: (r) => String(r.scoreTrack) },
  { label: '見込み', value: (r) => String(r.projected) },
  { label: '最初の3手', value: (r) => list(r.firstActions) },
  { label: '使ったスペース', value: (r) => list(r.spaces) },
  { label: '専用スペース', value: (r) => list(r.dedicatedSpaces) },
  { label: 'スペースの数（専用を含む）', value: (r) => String(r.spaces.length + r.dedicatedSpaces.length) },
  { label: 'パス順・ボーナスタイル', value: (r) => `${r.passRank ?? '-'}・${r.bonusTile ?? '-'}` },
  {
    label: '襲撃（宣言/結果/点）',
    value: (r) => (r.raid === null ? '-' : `${r.raid.declared}/${r.raid.result}/${r.raidPoints}`),
  },
];

const row = (cells: readonly string[]): string => `| ${cells.map((c) => c.replace(/\|/g, '｜')).join(' | ')} |`;

/** 既定の出力（Markdown の表。席を列、指標を行にする）。 */
export const statsMarkdown = (stats: GameStats): string => {
  const seats = stats.seats;
  const header = [row(['指標', ...seats.map((s) => `P${s.seat}`)]), row(['---', ...seats.map(() => '---')])];
  const lines: string[] = [
    `記録：シード ${stats.seed}・データの版 ${stats.dataVersion}・${stats.moves}手（再生 ${stats.replayed}手）`,
  ];
  if (stats.stoppedAt !== null) lines.push(`注意：いまのデータで再生できない手があったため、${stats.replayed}手目までの値である（${stats.stoppedAt}）。`);
  lines.push('', ...header);
  lines.push(row(['キャラクター・ボード・ボーナスタイル', ...seats.map((s) => `${s.character ?? '-'}・${s.board ?? '-'}・${s.draftBonusTile ?? '-'}`)]));
  const roundCount = Math.max(0, ...seats.map((s) => s.rounds.length));
  for (let i = 0; i < roundCount; i += 1) {
    for (const m of ROUND_METRICS) {
      lines.push(row([`R${i + 1} ${m.label}`, ...seats.map((s) => { const r = s.rounds[i]; return r === undefined ? '-' : m.value(r); })]));
    }
  }
  if (seats.every((s) => s.final !== null)) {
    lines.push(row(['最終得点（順位）', ...seats.map((s) => `${s.final?.total}（${s.final?.rank}位）`)]));
    lines.push(row(['基礎得点', ...seats.map((s) => String(s.final?.base))]));
    const axes = Object.keys(seats[0]?.final?.axes ?? {});
    for (const axis of axes) lines.push(row([`軸 ${axis}`, ...seats.map((s) => String(s.final?.axes[axis] ?? 0))]));
    lines.push(row(['終了時の金・資材（最後の生産の後）', ...seats.map((s) => `${s.final?.gold}・${s.final?.materials}`)]));
    lines.push(
      row(['得点トラックの出どころ', ...seats.map((s) => list((s.final?.scoreSources ?? []).map((x) => `${x.source}：${x.points}`)))]),
    );
  } else {
    lines.push('', '終局していないため、最終得点は出さない。');
  }
  return lines.join('\n');
};
