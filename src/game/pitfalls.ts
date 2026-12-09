// 落とし穴の注意（指示書 2026-11-12 対話プレイ強化 2-3、decisions.md 3-6）。
// 過去の対局で実際に失点になった型を1か所にまとめる。型ごとに「どの選択待ちで、どの値を比べるか」を持ち、
// 局面の写しに選択肢を適用した結果を queries の値で前後に比べて求める。ルールは計算しない。
// 先を見せない規則（乱数の消費・非公開情報の公開、history.ts の hiddenFuture）に当たる選択肢は適用せず、注意を出さない。
// 注意は事実（数値とその変化）だけを書き、どの手が良いかの助言を書かない。カードやキャラクターごとの分岐を書かない。

import { GAME_DATA } from '../data/index.ts';
import type { Building, GameData, Terrain } from '../data/types.ts';
import { buildingCount, regularWorkerCap, tokenBudget, usableRegular, usableTemp } from './core.ts';
import { applyMove, getOptions } from './engine.ts';
import { hiddenFuture } from './history.ts';
import { buildingLabel, conversionLabel, terrainLabel } from './labels.ts';
import { currentRaidCard, describeRaidOutcomes, natureParkPoints, raidNeed } from './queries.ts';
import { targetOf } from './targets.ts';
import type { GameState, Option, PlayerState, Task } from './types.ts';

export const PITFALL_KINDS = ['natureBreak', 'goalBreak', 'raidRepel', 'officeConvert', 'passLeftover', 'forcedBuild', 'migrationCap'] as const;
export type PitfallKind = (typeof PITFALL_KINDS)[number];

export type Pitfall = {
  readonly kind: PitfallKind;
  /**
   * 注意の対象の選択肢 ID（getOptions の順）。いずれも適用して比べた選択肢である。
   * 適用せずに出した注意（最後の襲撃の宣言で、公開中の襲撃カードの文を示すもの）は空にする。
   */
  readonly options: readonly string[];
  readonly text: string;
};

/**
 * 全体の目標の予約（指示書 2026-12-09 長期目標 2-2・2-4）。登録した当てはめのマスと、そのマスに置く予定のもの。
 * 計画都市は「このマスにこの建物（この種類の土地タイル）」、自然公園は「このマスに建てない（この種類の土地タイル）」。
 * 予約は対話プレイのコマンドが読んで渡す。src/game/ はファイルを読まない。
 */
export type Reservation = {
  readonly seat: number;
  /** 表示名（「PC01」「公園の組2」）。 */
  readonly goal: string;
  readonly kind: 'planned' | 'park';
  readonly cell: string;
  /** 置く土地タイルの種類（指定なしは null）。 */
  readonly terrain: Terrain | null;
  /** 建てる建物の種類（計画都市の「任意の建物」と自然公園は null）。 */
  readonly building: Building | null;
};

/** 選択肢を1つ（必要なら続けて数個）適用した写し。先を見せない規則に当たれば null。 */
type Apply = (ids: readonly string[], from?: GameState) => GameState | null;

type Context = {
  readonly state: GameState;
  readonly task: Task;
  readonly player: PlayerState;
  readonly options: readonly Option[];
  readonly apply: Apply;
  readonly d: GameData;
  /** 選択待ちの席の予約。 */
  readonly reservations: readonly Reservation[];
};

type Rule = {
  readonly kind: PitfallKind;
  /** 対象の選択待ちの種類。null はすべての選択待ち。 */
  readonly tasks: readonly Task['t'][] | null;
  readonly check: (ctx: Context) => Pitfall[];
};

const playerIn = (state: GameState, index: number): PlayerState | undefined => state.players[index];

const topOf = (state: GameState): Task | undefined => state.stack[state.stack.length - 1];

/** 番号つきの選択肢の一覧（「12・13番」）。 */
const numbers = (ctx: Context, ids: readonly string[]): string =>
  ids.map((id) => ctx.options.findIndex((o) => o.id === id) + 1).filter((n) => n > 0).join('・');

// ---------------------------------------------------------------------------
// 1. 自然公園を崩す：建設・土地タイルの配置で、自然公園の見込み（natureParkPoints）が下がる選択肢
// ---------------------------------------------------------------------------

/** 建設は選んだ建物を確定（done）したときに建つため、確定できるなら確定まで進めた写しで比べる。 */
const settled = (ctx: Context, s: GameState | null): GameState | null => {
  if (s === null) return null;
  const top = topOf(s);
  if (top?.t === 'build' && top.player === ctx.player.index && top.picks.length > 0 && getOptions(s, ctx.d).some((o) => o.id === 'done')) {
    return ctx.apply(['done'], s);
  }
  return s;
};

const natureBreak: Rule = {
  kind: 'natureBreak',
  tasks: ['build', 'placeTiles'],
  check: (ctx) => {
    const base = settled(ctx, ctx.state);
    const before = natureParkPoints(playerIn(base ?? ctx.state, ctx.player.index) ?? ctx.player, ctx.d);
    if (before === 0) return [];
    const drops = new Map<number, { cells: string[]; ids: string[] }>();
    for (const o of ctx.options) {
      const target = targetOf(o);
      if (target?.kind !== 'cell') continue;
      const after = settled(ctx, ctx.apply([o.id]));
      const p = after === null ? undefined : playerIn(after, ctx.player.index);
      if (p === undefined) continue;
      const now = natureParkPoints(p, ctx.d);
      if (now >= before) continue;
      const entry = drops.get(now) ?? { cells: [], ids: [] };
      if (!entry.cells.includes(target.cell)) entry.cells.push(target.cell);
      entry.ids.push(o.id);
      drops.set(now, entry);
    }
    const verb = ctx.task.t === 'build' ? '建てる' : '置く';
    return [...drops].sort(([a], [b]) => a - b).map(([now, e]) => ({
      kind: 'natureBreak',
      options: e.ids,
      text: `${e.cells.join('・')} に${verb}と自然公園 ${before}→${now}点（${numbers(ctx, e.ids)}番）`,
    }));
  },
};

// ---------------------------------------------------------------------------
// 1-2. 全体の目標の予約を崩す：予約したマスに予約と違う建物・土地タイルを置く、自然公園の予約のマスに建てる選択肢
// （指示書 2026-12-09 長期目標 2-4）。選択肢 ID の建物・土地の種類と予約を比べるだけで、局面は適用しない。
// ---------------------------------------------------------------------------

const goalBreak: Rule = {
  kind: 'goalBreak',
  tasks: ['build', 'placeTiles'],
  check: (ctx) => {
    if (ctx.reservations.length === 0) return [];
    const byText = new Map<string, string[]>();
    for (const o of ctx.options) {
      const target = targetOf(o);
      if (target?.kind !== 'cell' || target.variant === null) continue;
      for (const r of ctx.reservations) {
        if (r.cell !== target.cell) continue;
        let what: string | null = null;
        if (target.variantKind === 'building') {
          if (r.kind === 'park') what = '';
          else if (r.building !== null && r.building !== target.variant) what = `${buildingLabel(r.building)}の`;
        } else if (target.variantKind === 'terrain' && r.terrain !== null && r.terrain !== target.variant) {
          what = `${terrainLabel(r.terrain)}の`;
        }
        if (what === null) continue;
        const text = `${r.cell} は ${r.goal} の${what}予約`;
        byText.set(text, [...(byText.get(text) ?? []), o.id]);
      }
    }
    return [...byText].map(([text, ids]) => ({ kind: 'goalBreak', options: ids, text: `${text}（${numbers(ctx, ids)}番）` }));
  },
};

// ---------------------------------------------------------------------------
// 2. 撃退できるのに選ばない：襲撃の宣言で、撃退の選択肢があるとき
// ---------------------------------------------------------------------------

const SNAP_KEYS = [
  ['score', '得点'],
  ['gold', '金'],
  ['materials', '資材'],
  ['goldProduction', '金の生産力'],
  ['materialProduction', '資材の生産力'],
  ['militaryTokens', 'トークン'],
] as const;

const diffText = (before: PlayerState, after: PlayerState): string => {
  const parts = SNAP_KEYS.flatMap(([key, label]) => {
    const n = after[key] - before[key];
    return n === 0 ? [] : [`${label}${n > 0 ? '+' : ''}${n}`];
  });
  const pending = after.pendingLosses.length - before.pendingLosses.length;
  if (pending > 0) parts.push(`次の収入の後に損失${pending}件`);
  return parts.join(' ') || '増減なし';
};

const RAID_NAMES: Readonly<Record<string, string>> = { 'raid:repel': '撃退', 'raid:defense': '防衛', 'raid:none': '宣言なし' };

const raidRepel: Rule = {
  kind: 'raidRepel',
  tasks: ['raidDeclare'],
  check: (ctx) => {
    if (!ctx.options.some((o) => o.id === 'raid:repel')) return [];
    const need = raidNeed(ctx.state, ctx.player);
    const head = `撃退を選べる（軍事力トークン${need.repel}個${ctx.options.some((o) => o.id === 'raid:defense') ? `・防衛は${need.defense}個` : ''}）`;
    const ids = ['raid:repel', 'raid:defense', 'raid:none'].filter((id) => ctx.options.some((o) => o.id === id));
    const results = ids.map((id) => {
      const after = ctx.apply([id]);
      const p = after === null ? undefined : playerIn(after, ctx.player.index);
      return p === undefined ? null : `${RAID_NAMES[id]} ${diffText(ctx.player, p)}`;
    });
    if (results.every((r): r is string => r !== null)) {
      return [{ kind: 'raidRepel', options: ids, text: `${head}。宣言の直後の差：${results.join('／')}` }];
    }
    // 最後の宣言はラウンドの終わり（次の襲撃カードの公開）まで進むため適用しない。公開中の襲撃カードの文で示す。
    const card = currentRaidCard(ctx.state, ctx.d);
    const o = card === null ? null : describeRaidOutcomes(card, ctx.d, ctx.state.round);
    return [{ kind: 'raidRepel', options: [], text: o === null ? head : `${head}。撃退成功 ${o.repelled}／防衛成功 ${o.defended}／防衛失敗 ${o.defenseFailed}` }];
  },
};

// ---------------------------------------------------------------------------
// 3. 役所の変換が出なくなる：福祉で臨時ワーカーの人数を選ぶ場面
// ---------------------------------------------------------------------------

/** 福祉の処理を、組の選択（actionChoice）を1つ選んだところまで進め、役所の変換（welfareConvert）が積まれたか。 */
const convertOffered = (ctx: Context, s: GameState | null): boolean | null => {
  if (s === null) return null;
  // 変換のタスクは役所があれば積まれるため、変換に使える臨時ワーカーが残っているかも確かめる（選択肢がなければ不発になる）。
  const has = (x: GameState): boolean =>
    x.stack.some((t) => t.t === 'welfareConvert' && t.player === ctx.player.index) && usableTemp(x.players[ctx.player.index] ?? ctx.player) > 0;
  if (has(s)) return true;
  const top = topOf(s);
  if (top?.t === 'actionChoice' && top.action === 'welfare' && top.player === ctx.player.index) {
    const first = getOptions(s, ctx.d)[0];
    const next = first === undefined ? null : ctx.apply([first.id], s);
    return next === null ? null : has(next);
  }
  return false;
};

const officeConvert: Rule = {
  kind: 'officeConvert',
  tasks: ['payWorkers'],
  check: (ctx) => {
    const task = ctx.task;
    if (task.t !== 'payWorkers' || !task.target.startsWith('act:welfare')) return [];
    if (buildingCount(ctx.player, 'office') === 0 || usableTemp(ctx.player) === 0) return [];
    const lost = ctx.options.filter((o) => convertOffered(ctx, ctx.apply([o.id])) === false);
    if (lost.length === 0 || lost.length === ctx.options.length) return [];
    const temps = lost.map((o) => Number(o.id.slice('temp:'.length)));
    const rate = ctx.d.params.buildings.effects.office.welfareConvertMaterialsByCount[buildingCount(ctx.player, 'office')] ?? 0;
    return [{
      kind: 'officeConvert',
      options: lost.map((o) => o.id),
      text: `臨時ワーカーを${temps.join('・')}人使うと、変換に使える臨時ワーカーが残らず役所の変換（臨時ワーカー1→資材${rate}）が出ない（${numbers(ctx, lost.map((o) => o.id))}番）`,
    }];
  },
};

// ---------------------------------------------------------------------------
// 4. 残したままのパス：使えるワーカーが残っているときのパス
// ---------------------------------------------------------------------------

/** フリーアクション・能力のうち、軍事力トークンが増える選択肢（1段の選択を挟むものは、そのどれかで増えれば数える）。 */
const tokenGainers = (ctx: Context): string[] => {
  const index = ctx.player.index;
  const gained = (x: GameState): boolean => (playerIn(x, index)?.militaryTokens ?? 0) > ctx.player.militaryTokens;
  return ctx.options
    .filter((o) => o.id.startsWith('free:') || o.id.startsWith('ability:'))
    .filter((o) => {
      const s = ctx.apply([o.id]);
      if (s === null) return false;
      if (gained(s)) return true;
      const top = topOf(s);
      if (top === undefined || !('player' in top) || top.player !== index) return false;
      return getOptions(s, ctx.d).some((sub) => {
        const t = ctx.apply([sub.id], s);
        return t !== null && gained(t);
      });
    })
    .map((o) => o.id);
};

const passLeftover: Rule = {
  kind: 'passLeftover',
  tasks: ['turn'],
  check: (ctx) => {
    if (!ctx.options.some((o) => o.id === 'pass')) return [];
    const regular = usableRegular(ctx.player);
    const temp = usableTemp(ctx.player);
    const lastRound = ctx.state.round >= ctx.d.params.rounds;
    const out: Pitfall[] = [];
    if (regular + temp > 0) {
      out.push({ kind: 'passLeftover', options: ['pass'], text: `パスすると通常ワーカー${regular}人・臨時ワーカー${temp}人が使われずに残る` });
    }
    // 襲撃の宣言の場面ではフリーアクション・能力を使えない（engine.ts の raidOptions）。防衛に足りず、トークンを得る手がいま
    // 選べるなら、パスの前に使うよう知らせる（ゲーム20の観察）。
    const need = raidNeed(ctx.state, ctx.player).defense;
    if (need > tokenBudget(ctx.d, ctx.player)) {
      const gainers = tokenGainers(ctx);
      if (gainers.length > 0) {
        out.push({
          kind: 'passLeftover',
          options: ['pass'],
          text: `防衛に軍事力トークン${need}個が要るが、いま払えるのは${tokenBudget(ctx.d, ctx.player)}個。襲撃の宣言ではフリーアクション・能力を使えないため、トークンを得る手（${numbers(ctx, gainers)}番）はパスの前に使う`,
        });
      }
    }
    if (lastRound) {
      const convs = ctx.d.params.freeActions.conversions.filter((c) => ctx.options.some((o) => o.id === `free:${c.id}` || o.id.startsWith(`free:${c.id}:`)));
      const parts = [
        `最終ラウンド：金${ctx.player.gold}・資材${ctx.player.materials}は終了時に得点にならない`,
        convs.length > 0 ? `まだ使える変換 ${convs.map((c) => conversionLabel(c).replace(/^フリーアクション：/, '')).join('、')}` : '',
      ].filter((x) => x !== '');
      if (ctx.player.gold + ctx.player.materials > 0 || convs.length > 0) out.push({ kind: 'passLeftover', options: ['pass'], text: parts.join('。') });
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// 5. 強制の建設：到達報酬などで、選ばずに済ませられない建設が次に入る選択肢
// ---------------------------------------------------------------------------

/** 効果で積まれた建設（アクションの建設ではなく、1軒は建てる）の数。 */
const forcedBuilds = (s: GameState, player: number): Task[] =>
  s.stack.filter((t) => t.t === 'build' && t.player === player && t.spec.tier === null && t.spec.min >= 1);

const forcedBuild: Rule = {
  kind: 'forcedBuild',
  tasks: null,
  check: (ctx) => {
    if (ctx.task.t === 'draftPick') return [];
    const before = forcedBuilds(ctx.state, ctx.player.index).length;
    const byText = new Map<string, string[]>();
    for (const o of ctx.options) {
      const after = ctx.apply([o.id]);
      if (after === null) continue;
      const added = forcedBuilds(after, ctx.player.index).slice(before);
      for (const t of added) {
        if (t.t !== 'build') continue;
        const where = t.spec.terrain === null ? '' : `${terrainLabel(t.spec.terrain)}へ`;
        const what = !t.spec.payGold && !t.spec.payMaterials ? '無料建設' : '建設（コストを払う）';
        const text = `次に${where}${what}が入る（選ばずに済ませられない）`;
        byText.set(text, [...(byText.get(text) ?? []), o.id]);
      }
    }
    return [...byText].map(([text, ids]) => ({ kind: 'forcedBuild', options: ids, text: `${numbers(ctx, ids)}番：${text}` }));
  },
};

// ---------------------------------------------------------------------------
// 7. 上限での移住：通常ワーカーが上限のときの、通常ワーカーを得る移住の行動
//    （G21 で2回、G23・G24 で各1回、上限のまま移住・通常を打って資材1だけを得た）
// ---------------------------------------------------------------------------

const migrationCap: Rule = {
  kind: 'migrationCap',
  tasks: ['turn'],
  check: (ctx) => {
    const cap = regularWorkerCap(ctx.d, ctx.player);
    if (ctx.player.regularWorkers < cap) return [];
    const hit = ctx.options.filter((o) => {
      const [kind, action, tier] = o.id.split(':');
      if (kind !== 'act' || action !== 'migration') return false;
      const spec = ctx.d.params.actions.migration[tier as keyof GameData['params']['actions']['migration']];
      return spec !== undefined && spec.regularWorkers > 0;
    });
    if (hit.length === 0) return [];
    return [{
      kind: 'migrationCap',
      options: hit.map((o) => o.id),
      text: `通常ワーカーは${ctx.player.regularWorkers}人で上限${cap}人に達しており、移住で通常ワーカーは増えない（${numbers(ctx, hit.map((o) => o.id))}番）`,
    }];
  },
};

/** 型の一覧。表示はこの順に並べる。 */
export const PITFALL_RULES: readonly Rule[] = [natureBreak, goalBreak, raidRepel, officeConvert, passLeftover, forcedBuild, migrationCap];

/**
 * いまの選択待ちに対する注意。選択待ちがない・終局した局面では空。
 * 選択肢を適用した写しのうち、乱数を消費した・非公開情報を公開したもの（hiddenFuture）は比べない。
 */
export const pitfalls = (state: GameState, d: GameData = GAME_DATA, reservations: readonly Reservation[] = []): Pitfall[] => {
  const task = topOf(state);
  if (task === undefined || state.phase === 'over' || !('player' in task)) return [];
  const player = playerIn(state, task.player);
  if (player === undefined) return [];
  const options = getOptions(state, d);
  if (options.length === 0) return [];
  const cache = new Map<string, GameState | null>();
  const apply: Apply = (ids, from = state) => {
    let s: GameState | null = from;
    for (const id of ids) {
      if (s === null) return null;
      const prev: GameState = s;
      const key = from === state && ids.length === 1 ? id : null;
      if (key !== null && cache.has(key)) return cache.get(key) ?? null;
      let next: GameState | null;
      try {
        next = getOptions(prev, d).some((o) => o.id === id) ? applyMove(prev, id, d) : null;
      } catch {
        next = null;
      }
      if (next !== null && hiddenFuture(prev, next) !== null) next = null;
      if (key !== null) cache.set(key, next);
      s = next;
    }
    return s;
  };
  const ctx: Context = { state, task, player, options, apply, d, reservations: reservations.filter((r) => r.seat === task.player) };
  return mergeGoalBreaks(PITFALL_RULES.filter((r) => r.tasks === null || r.tasks.includes(task.t)).flatMap((r) => r.check(ctx)));
};

/**
 * 予約の注意が自然公園を崩す注意と同じ選択肢に重なるときは、自然公園の行に予約の文を足して1行にまとめる（指示書 2026-12-09 2-4）。
 * 例：「E5 に建てると自然公園 8→5点（3番）。E5 は公園の組2の予約」。
 */
const mergeGoalBreaks = (items: readonly Pitfall[]): Pitfall[] => {
  const out = items.map((p) => ({ ...p }));
  const merged = new Set<number>();
  out.forEach((g, gi) => {
    if (g.kind !== 'goalBreak') return;
    const ni = out.findIndex((n) => n.kind === 'natureBreak' && n.options.some((id) => g.options.includes(id)));
    const n = out[ni];
    if (n === undefined) return;
    out[ni] = { ...n, options: [...new Set([...n.options, ...g.options])], text: `${n.text}。${g.text.replace(/（[\d・]+番）$/, '')}` };
    merged.add(gi);
  });
  return out.filter((_, i) => !merged.has(i));
};

/** 注意の行（1回の出力で max 行まで、越える分は「ほか N 件」）。 */
export const pitfallLines = (items: readonly Pitfall[], max = 5): string[] => {
  if (items.length <= max) return items.map((p) => `注意：${p.text}`);
  return [...items.slice(0, max - 1).map((p) => `注意：${p.text}`), `注意：ほか ${items.length - (max - 1)} 件`];
};
