// 対局を通した目標（全体の目標）の表示・登録・知らせ（指示書 2026-12-09 長期目標 2-2〜2-4、decisions.md 3-11）。
// 進み具合（当てはめと足りない数）は src/game/goals.ts（queries.plannedCityProgress・natureParkProgress）が求め、
// 登録した当てはめのいまの評価は queries.plannedFitAt・parkFitAt が行う。ここでは形も得点も計算せず、文にするだけである。
// 出すのは事実と「いちばん近い当てはめ」の印までで、どの目標を狙うべきかは出さない（ユーザー決定 2026-12-09）。
// 登録は狙い（plan --set）と同じファイル（.play/plan-P<席>.json、オンライン版は資格情報の隣）の goals に持ち、記録には入れない。

import { GAME_DATA, type Building, type GameData, type Terrain } from '../../src/data/index.ts';
import { queries, type GameState, type PlayerState, type Reservation } from '../../src/game/index.ts';
import { PlayError } from './record.ts';

export const MAX_GOALS = 3;
export const MAX_GOAL_LINES = 3;

type FitSlot = queries.FitSlot;
type Placement = queries.GoalFit['placement'];

/** 前回の出力のときの目標の状態（変化があったときだけ知らせるため）。 */
export type GoalMemo = {
  /** 足りない数。崩れていれば null。 */
  readonly missing: number | null;
  /** マスごとの状態（done・needBuilding・needLand）。 */
  readonly cells: Readonly<Record<string, string>>;
  /** 達成した席（計画都市、先着順）。 */
  readonly claims: readonly number[];
  /** 他の席のいちばん近い当てはめの足りない数（計画都市）。 */
  readonly others: Readonly<Record<string, number | null>>;
  readonly declarable: boolean;
  /** 自然公園の得点（自然公園）。 */
  readonly score: number;
};

export type GoalEntry = {
  /** 登録の書き方（「PC01#1」「park:2#1」）。 */
  readonly id: string;
  readonly kind: 'planned' | 'park';
  /** 計画都市カードの番号か、自然公園カードの番号。 */
  readonly card: string;
  /** 自然公園のセットの番号（1始まり）。 */
  readonly set?: number;
  /** 登録した時点の当てはめのマスと条件。 */
  readonly slots: readonly FitSlot[];
  readonly memo: GoalMemo;
};

const FORMS = 'PC01#1（show --only goals に出た計画都市の番号と当てはめの番号）・park:<組>#<当てはめの番号>';

const label = (g: GoalEntry): string => (g.kind === 'planned' ? g.card : `公園の組${g.set ?? '?'}`);

const terrainText = (t: Terrain | null): string => (t === null ? '土地' : queries.terrainLabel(t));
const buildingText = (b: Building | null): string => (b === null ? '建物' : queries.buildingLabel(b));

/** 当てはめの足りないもの（マスごと）。済んだマスは出さない。 */
export const needsText = (p: Placement): string => {
  const parts = p.slots.flatMap((s) => {
    if (s.status === 'done') return [];
    if (p.kind === 'park') return [`${s.cell} に${terrainText(s.terrain)}`];
    if (s.status === 'needBuilding') return [`${s.cell} に${buildingText(s.building)}`];
    return [`${s.cell} に${terrainText(s.terrain)}＋${buildingText(s.building)}`];
  });
  if (p.bridge > 0) parts.push(`つなぐ土地${p.bridge}枚`);
  return parts.join('・') || 'なし';
};

const playerOf = (state: GameState, seat: number): PlayerState | undefined => state.players[seat];

/** 登録した当てはめのいまの評価（計画都市は plannedFitAt、自然公園は parkFitAt）。崩れていれば理由の文。 */
const fitNow = (state: GameState, seat: number, g: GoalEntry, d: GameData): Placement | string => {
  const player = playerOf(state, seat);
  if (player === undefined || player.boardId === null) return '盤面がない';
  return g.kind === 'planned' ? queries.plannedFitAt(d, player, g.slots) : queries.parkFitAt(d, player, g.slots);
};

const memoOf = (state: GameState, seat: number, g: GoalEntry, d: GameData): GoalMemo => {
  const now = fitNow(state, seat, g, d);
  const placement = typeof now === 'string' ? null : now;
  const progress = g.kind === 'planned' ? queries.plannedCityProgress(state, d, seat).find((p) => p.card === g.card) : undefined;
  const player = playerOf(state, seat);
  return {
    missing: placement?.steps ?? null,
    cells: Object.fromEntries((placement?.slots ?? []).map((s) => [s.cell, s.status])),
    claims: progress?.claims ?? [],
    others: Object.fromEntries((progress?.others ?? []).map((o) => [String(o.seat), o.rank === null ? o.missing : 0])),
    declarable: progress?.declarable ?? false,
    score: g.kind === 'park' && player !== undefined ? queries.natureParkPoints(player, d) : 0,
  };
};

/** 登録の書き方を確かめ、いまの当てはめを登録の形にする。知らない書き方・番号は、書ける形を添えて失敗する。 */
export const parseGoals = (spec: string, state: GameState, seat: number, d: GameData = GAME_DATA): GoalEntry[] => {
  const items = spec.split(',').map((s) => s.trim()).filter((s) => s !== '');
  if (items.length === 0) throw new PlayError(`目標が空である（書ける形：${FORMS}）`);
  if (items.length > MAX_GOALS) throw new PlayError(`全体の目標は ${MAX_GOALS} 件までである：${items.length}件`);
  const planned = queries.plannedCityProgress(state, d, seat);
  const park = queries.natureParkProgress(state, d, seat);
  return items.map((item) => {
    // 1件でも誤りがあれば、ほかの件も登録しない（ゲーム27：誤りのない PC11#1 も入らなかったのに打ち手は気づかなかった）。
    const bad = (why: string): PlayError => new PlayError(`${why}：${item}（ほかの件も登録しなかった。書ける形：${FORMS}。候補は show --only goals）`);
    const city = /^(PC\d+)#(\d+)$/.exec(item);
    const set = /^park:(\d+)#(\d+)$/.exec(item);
    let entry: Omit<GoalEntry, 'memo'>;
    if (city !== null) {
      const card = city[1] ?? '';
      const progress = planned.find((p) => p.card === card);
      if (progress === undefined) throw bad('場に公開されていない（自分の専用でもない）計画都市である');
      if (progress.selfClaimed) throw bad('自分が達成済みの計画都市である');
      const fit = progress.fits.find((f) => f.number === Number(city[2]));
      if (fit === undefined) throw bad(`当てはめの番号がない（1〜${progress.fits.length}）`);
      entry = { id: item, kind: 'planned', card, slots: fit.slots };
    } else if (set !== null) {
      const sp = park?.sets.find((s) => s.set === Number(set[1]));
      if (park === null || sp === undefined) throw bad(`自然公園の組の番号がない（1〜${park?.sets.length ?? 0}）`);
      const fit = sp.fits.find((f) => f.number === Number(set[2]));
      if (fit === undefined) throw bad(sp.counted !== null ? `組${sp.set} はもう数えている（登録できるのは #1 だけ）` : `当てはめの番号がない（1〜${sp.fits.length}）`);
      entry = { id: item, kind: 'park', card: park.card, set: sp.set, slots: fit.slots };
    } else {
      throw bad('知らない目標の書き方である');
    }
    return { ...entry, memo: memoOf(state, seat, { ...entry, memo: EMPTY_MEMO }, d) };
  });
};

const EMPTY_MEMO: GoalMemo = { missing: null, cells: {}, claims: [], others: {}, declarable: false, score: 0 };

/** ファイルから読んだ目標を確かめる（形の崩れたものは捨てる）。 */
export const readGoals = (v: unknown): GoalEntry[] => {
  if (!Array.isArray(v)) return [];
  return v.filter(
    (g): g is GoalEntry =>
      typeof g === 'object' && g !== null && typeof g.id === 'string' && (g.kind === 'planned' || g.kind === 'park') && typeof g.card === 'string' && Array.isArray(g.slots) && typeof g.memo === 'object',
  );
};

/** 予約（落とし穴の注意 goalBreak に渡す）。自分が達成した計画都市の予約は外す。 */
export const reservationsOf = (state: GameState, seat: number, goals: readonly GoalEntry[]): Reservation[] =>
  goals
    .filter((g) => g.kind === 'park' || !(state.plannedCityClaims[g.card] ?? []).includes(seat))
    .flatMap((g) => g.slots.map((s) => ({ seat, goal: label(g), kind: g.kind, cell: s.cell, terrain: s.terrain, building: g.kind === 'park' ? null : s.building })));

/** マスの状態が変わったところ（「C4 に住宅」）。 */
const changedCells = (state: GameState, seat: number, before: GoalMemo, after: GoalMemo): string[] => {
  const player = playerOf(state, seat);
  return Object.entries(after.cells).flatMap(([cell, status]) => {
    if (before.cells[cell] === status || player === undefined) return [];
    const c = cell as keyof PlayerState['buildings'];
    const b = player.buildings[c];
    const t = player.land[c];
    if (b !== undefined) return [`${cell} に${queries.buildingLabel(b)}`];
    return t === undefined ? [] : [`${cell} に${queries.terrainLabel(t)}`];
  });
};

/** 目標1件の知らせ（前回の出力から変わったことだけ）。優先度の高い順。 */
const goalChange = (state: GameState, seat: number, g: GoalEntry, now: GoalMemo, d: GameData): { line: string; priority: number }[] => {
  const was = g.memo;
  const out: { line: string; priority: number }[] = [];
  if (now.missing === null && was.missing !== null) {
    const fit = fitNow(state, seat, g, d);
    const alt =
      g.kind === 'planned'
        ? queries.plannedCityProgress(state, d, seat).find((p) => p.card === g.card)?.fits[0]
        : queries.natureParkProgress(state, d, seat)?.sets.find((s) => s.set === g.set)?.fits[0];
    const altText = alt === undefined ? '代わりの当てはめなし' : `代わり：#${alt.number} あと${alt.placement.steps}（plan --goal で登録し直す）`;
    out.push({ line: `${g.id} が崩れた（${typeof fit === 'string' ? fit : '-'}）。${altText}`, priority: 0 });
  }
  if (g.kind === 'planned') {
    const newly = now.claims.filter((p) => !was.claims.includes(p) && p !== seat);
    if (newly.length > 0) {
      const ranks = newly.map((p) => `P${p} が${now.claims.indexOf(p) + 1}位`).join('・');
      const next = queries.plannedCityProgress(state, d, seat).find((p) => p.card === g.card)?.ifNow ?? null;
      out.push({ line: `${g.card} を ${ranks}で達成。${next === null ? 'もう達成できない（上限）' : `いま達成すると${next.rank}位・${next.points}点`}`, priority: 1 });
    }
    if (now.missing !== null) {
      for (const [seatText, m] of Object.entries(now.others)) {
        if (m === null || now.claims.includes(Number(seatText))) continue;
        const before = was.others[seatText];
        const wasClose = before !== undefined && before !== null && was.missing !== null && before <= was.missing;
        if (m <= now.missing && !wasClose) out.push({ line: `${g.card} に P${seatText} が近い（P${seatText} あと${m}・自分 あと${now.missing}）`, priority: 2 });
      }
    }
    if (now.declarable && !was.declarable) out.push({ line: `${g.card} を宣言できる（plan:${g.card}）`, priority: 1 });
  }
  if (now.missing !== null && was.missing !== null && now.missing !== was.missing) {
    const cells = changedCells(state, seat, was, now);
    const done = g.kind === 'park' && now.missing === 0 ? `。形ができた（公園 ${was.score}→${now.score}点）` : '';
    out.push({ line: `${label(g)} あと${was.missing}→${now.missing}${cells.length > 0 ? `（${cells.join('・')}）` : ''}${done}`, priority: 3 });
  }
  return out;
};

/** 前回の出力から変化があった目標の行（3行まで）と、更新した目標（指示書 2026-12-09 2-3）。 */
export const goalNotices = (state: GameState, seat: number, goals: readonly GoalEntry[], d: GameData = GAME_DATA): { lines: string[]; goals: GoalEntry[] } => {
  const changes: { line: string; priority: number }[] = [];
  const next = goals.flatMap((g) => {
    const now = memoOf(state, seat, g, d);
    // 自分が達成した計画都市は予約も要らないため、知らせて登録から外す（ゲーム21で、達成済みの目標が残り打ち手が登録し直していた）。
    if (g.kind === 'planned' && now.claims.includes(seat)) {
      changes.push({ line: `${g.card} を${now.claims.indexOf(seat) + 1}位で達成した。登録から外した（次は show --only goals）`, priority: 1 });
      return [];
    }
    // 自然公園の組が、登録した土地と別の土地で数えられているときは「崩れた」と出さず、登録をその土地に移す
    // （ゲーム26：達成済みの park:3#1 が別の土地で「崩れた」と出た）。
    if (g.kind === 'park' && typeof fitNow(state, seat, g, d) === 'string') {
      const counted = queries.natureParkProgress(state, d, seat)?.sets.find((x) => x.set === g.set)?.counted ?? null;
      const player = playerOf(state, seat);
      if (counted !== null && player !== undefined) {
        const slots = counted.map((cell) => ({ cell, terrain: player.land[cell] ?? null, building: null }));
        const moved: GoalEntry = { ...g, slots, memo: EMPTY_MEMO };
        changes.push({ line: `${label(g)} は別の土地（${counted.join('・')}）で数えている。登録をその土地に移した`, priority: 3 });
        return [{ ...moved, memo: memoOf(state, seat, moved, d) }];
      }
    }
    changes.push(...goalChange(state, seat, g, now, d));
    return [{ ...g, memo: now }];
  });
  const sorted = changes.sort((a, b) => a.priority - b.priority).map((c) => c.line);
  const lines =
    sorted.length <= MAX_GOAL_LINES
      ? sorted.map((c) => `目標：${c}`)
      : [...sorted.slice(0, MAX_GOAL_LINES - 1).map((c) => `目標：${c}`), `目標：ほか ${sorted.length - (MAX_GOAL_LINES - 1)} 件（show --only goals で一覧）`];
  return { lines, goals: next };
};

/** 登録した目標の1〜2行（resume の「全体の目標：」と plan の一覧）。 */
export const goalBriefLines = (state: GameState, seat: number, goals: readonly GoalEntry[], d: GameData = GAME_DATA): string[] => {
  if (goals.length === 0) return ['全体の目標は未登録。show --only goals で候補を見る（plan --goal で登録）'];
  const planned = queries.plannedCityProgress(state, d, seat);
  return [
    '全体の目標：',
    ...goals.flatMap((g) => {
      const fit = fitNow(state, seat, g, d);
      const name = g.kind === 'planned' ? `${g.id}${cityName(d, g.card)}` : `${g.id}（${label(g)}）`;
      if (g.kind === 'planned' && (state.plannedCityClaims[g.card] ?? []).includes(seat)) return [`  ${name} 達成済み`];
      if (typeof fit === 'string') return [`  ${name} 崩れている（${fit}）。show --only goals で選び直す`];
      const progress = planned.find((p) => p.card === g.card);
      const others = (progress?.others ?? []).map((o) => (o.rank !== null ? `P${o.seat} 達成${o.rank}位` : `P${o.seat} あと${o.missing ?? '-'}`)).join('・');
      const tail = g.kind === 'planned' ? `｜${progress?.ifNow === null || progress === undefined ? 'もう達成できない' : `いま達成すると${progress.ifNow.rank}位・${progress.ifNow.points}点`}${others === '' ? '' : `｜他の席 ${others}`}` : '';
      return [`  ${name} あと${fit.steps}${tail}`, ...(fit.steps > 0 ? [`    次に要るもの：${needsText(fit)}`] : [])];
    }),
  ];
};

/** 下見の行：登録した目標の足りない数の前後（変化があったものだけ。点には換算しない、指示書 2026-12-09 2-4）。 */
export const goalDeltaLines = (start: GameState, end: GameState, seat: number, goals: readonly GoalEntry[], d: GameData = GAME_DATA): string[] =>
  goals.flatMap((g) => {
    if (g.kind === 'planned' && (start.plannedCityClaims[g.card] ?? []).includes(seat)) return [];
    if (g.kind === 'planned' && (end.plannedCityClaims[g.card] ?? []).includes(seat)) return [`目標：${g.card} を達成する`];
    const before = fitNow(start, seat, g, d);
    const after = fitNow(end, seat, g, d);
    if (typeof after === 'string') return typeof before === 'string' ? [] : [`目標：${g.id} が崩れる（${after}）`];
    if (typeof before === 'string') return [];
    return before.steps === after.steps ? [] : [`目標：${label(g)} あと${before.steps}→${after.steps}`];
  });

// ---------------------------------------------------------------------------
// show --only goals（指示書 2026-12-09 2-2）
// ---------------------------------------------------------------------------

const cityName = (d: GameData, id: string): string => queries.plannedCityName(d, id).replace(/^計画都市/, '');

/** 計画都市1枚の状態の文。 */
const cityStatus = (p: queries.PlannedCityProgress, seat: number): string => {
  const claims = p.claims.map((s, i) => `${s === seat ? '自分' : `P${s}`}が${i + 1}位`).join('・');
  if (p.selfClaimed) return `達成済み（${claims}）`;
  const head = claims === '' ? '未達成' : `達成 ${claims}`;
  const next = p.ifNow === null ? 'もう達成できない（上限）' : `いま達成すると${p.ifNow.rank}位・${p.ifNow.points}点`;
  const others = p.others.filter((o) => o.rank === null).map((o) => `P${o.seat} あと${o.missing ?? '-'}`).join('・');
  return `${head}｜${next}${p.declarable ? '｜★ いま宣言できる' : ''}${others === '' ? '' : `｜他の席 ${others}`}`;
};

type FitView = queries.GoalFit & { gain?: number; alone?: boolean };

const fitLines = (fits: readonly FitView[], all: boolean, indent: string, head = indent): string[] => {
  if (fits.length === 0) return [`${head}当てはめなし（この盤面では作れない）`];
  const gain = (f: FitView): string => (f.gain === undefined ? '' : `（+${f.gain}点${f.alone === true && fits[0]?.alone !== true ? '、ほかの組と重ならない' : ''}）`);
  const line = (f: FitView): string =>
    `${indent}#${f.number}${f.number === 1 ? '（いちばん近い）' : ''} あと${f.placement.steps}${gain(f)}：${needsText(f.placement)}`;
  const [first, ...rest] = fits;
  if (first === undefined) return [];
  // 近い順の候補がほかの組と土地を共有するときに足した「重ならない」当てはめは、--all でなくても置き方まで出す（ゲーム26の要望）。
  const alone = rest.filter((f) => f.alone === true && first.alone !== true);
  const brief = rest.filter((f) => !alone.includes(f));
  const lines = all
    ? fits.map(line)
    : [line(first), ...alone.map(line), ...(brief.length > 0 ? [`${indent}${brief.map((f) => `#${f.number} あと${f.placement.steps}${gain(f)}`).join('・')}（--all で詳しく）`] : [])];
  return lines.map((l, i) => (i === 0 ? `${head}${l.slice(indent.length)}` : l));
};

const SHAPE_TEXT: Readonly<Record<queries.ParkShape, string>> = { line: '直線', triangle: '三角', bent: '折れ' };

/** セットの定義の文（「森林・水場の直線」）。 */
const setDefinition = (s: queries.ParkSetProgress): string => `${s.terrains.map((t) => queries.terrainLabel(t)).join('・')}の${SHAPE_TEXT[s.shape]}`;

/** show --only goals の行（目安30行以内）。 */
export const goalsSection = (state: GameState, seat: number, goals: readonly GoalEntry[], all: boolean, d: GameData = GAME_DATA): string[] => {
  const planned = queries.plannedCityProgress(state, d, seat);
  const park = queries.natureParkProgress(state, d, seat);
  if (planned.length === 0 && park === null) return [`== 全体の目標の候補（P${seat}）：なし（個人ボードがまだない）`];
  const lines = [`== 全体の目標の候補（P${seat}。番号は plan --goal で使う、#1 がいちばん近い。足りない数は土地タイル＋建物の数）`];
  for (const p of planned) {
    lines.push(`${p.card}${cityName(d, p.card)}${p.private ? '（専用）' : ''} ${cityStatus(p, seat)}`);
    if (!p.selfClaimed && p.ifNow !== null) lines.push(...fitLines(p.fits, all, '  '));
  }
  if (park !== null) {
    lines.push(`公園 ${park.card}（いま${park.score}点。${park.sets.map((s) => `組${s.set} ${s.size}枚${s.points}点［${setDefinition(s)}］`).join('・')}。回転は可・鏡像は不可、同じ組は1つだけ数え、組どうしは土地を共有しない）`);
    for (const s of park.sets) {
      if (s.counted !== null) {
        const fragile = s.fragile.length === 0 ? '建てても別の配置で数える' : `建てると下がる：${s.fragile.join('・')}`;
        lines.push(`  組${s.set} 数えている：${s.counted.join('・')}（${fragile}。park:${s.set}#1 で予約できる）`);
        continue;
      }
      lines.push(...fitLines(s.fits, all, '      ', `  組${s.set} `));
    }
    // +N 点は公園の点の増分である。ほかの組と土地を共有する置き方では、その組の数え直しを引いた差になる（ゲーム21の要望）。
    if (park.sets.some((s) => s.fits.some((f) => f.gain !== undefined && f.gain < s.points)))
      lines.push('  （+N点が組の点より小さい置き方は、土地を共有するほかの組を数えなくなる分を引いた増分）');
    const setsText = (sets: readonly number[]): string => (sets.length === 0 ? '' : `、${sets.map((n) => `組${n}`).join('・')}`);
    if (park.oneTile.length > 0) lines.push(`  あと1枚で増える：${park.oneTile.map((t) => `${t.cell} に${queries.terrainLabel(t.terrain)}（+${t.gain}点${setsText(t.sets)}）`).join('・')}`);
  }
  lines.push(goals.length === 0 ? '登録：なし（plan --seat <席> --goal PC01#1,park:2#1 で最大3件）' : `登録：${goals.map((g) => g.id).join('・')}（plan --seat <席> で一覧）`);
  return lines;
};
