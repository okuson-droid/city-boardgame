// 手の下見（move --dry-run、指示書 2026-11-12 対話プレイ強化 2-2）。
// 指定した選択肢を局面の写しに順に適用し、記録を変えずに、起きた出来事・自分の増減・得点の見込みの増減・残る選択待ちを出す。
// 先を見せない規則：乱数を消費する選択の手前で止め、非公開情報が公開される選択（hiddenFuture）の後は公開されたものを伏せて ID の指定だけ続け、選択待ちが他の席に移った後は適用しない。
// ルールは計算しない。進行は applyMove、見込みは projectedScores、増減は deltas.ts の snapshot の差だけから得る。

import { GAME_DATA, SCORE_AXES, type GameData } from '../../src/data/index.ts';
import { DELTA_KEYS, snapshot } from '../../src/game/deltas.ts';
import { applyMove, decider, deltaText, hiddenFuture, projectedScores, queries, type GameState } from '../../src/game/index.ts';
import { stepLines } from './compact.ts';
import { goalDeltaLines, type GoalEntry } from './goals.ts';
import { PlayError, resolveSpec, stageOptionsLine, stepFrom, type Step } from './record.ts';

/** 1つの手順の下見の結果。 */
export type Preview = {
  readonly specs: readonly string[];
  readonly steps: readonly Step[];
  readonly start: GameState;
  readonly end: GameState;
  /** 途中で止めた理由（何個目の手前か）。最後まで適用できたら null。 */
  readonly stopped: string | null;
  /** 途中で選べない選択肢があった（その旨と何個目か）。あれば下見は無効。 */
  readonly failed: string | null;
  /** 非公開の情報が公開され、その内容と以後の出来事を伏せた（その旨と何個目か）。なければ null。 */
  readonly concealed: string | null;
};

const HIDDEN_REASON: Readonly<Record<'random' | 'reveal', string>> = {
  random: '乱数を消費する',
  reveal: '非公開の情報が公開される',
};

/** 公開を伴う手の出来事から、新しく公開・引いたものを除く。自分が獲得した特別な市民カードは選んだものであるため残す。 */
const concealStep = (step: Step, seat: number): Step => ({
  ...step,
  events: step.events.filter((e) => e.type !== 'round'),
  reveal: { specialCitizens: [], plannedCities: [], bonusTiles: [], hands: {}, privatePlanned: {}, acquired: { [seat]: step.reveal.acquired[seat] ?? [] } },
});

/** 下見する席に見えている札の番号（特別な市民カード・計画都市の公開分と、自分の手札・専用の計画都市）。 */
const visibleCards = (state: GameState, seat: number): Set<string> => {
  const self = state.players[seat];
  return new Set([...state.scRevealed, ...state.plannedCityRevealed, ...(self?.hand ?? []), ...(self?.privatePlannedCities ?? []), ...(self?.specialCitizens ?? [])]);
};

/** 公開で新しく見えるようになった札の番号のうち、下見を始めた時点で見えていなかったもの。 */
const newlyRevealed = (step: Step, seat: number, before: ReadonlySet<string>): string[] =>
  [...step.reveal.specialCitizens, ...step.reveal.plannedCities, ...(step.reveal.hands[seat] ?? []), ...(step.reveal.privatePlanned[seat] ?? [])].filter((id) => !before.has(id));

/**
 * 1つの手順を写しに適用する。seat は下見する席（選択待ちがその席でなければ適用しない）。
 * 非公開の情報が公開される手（特別な市民カードの補充・カードを引くなど）の後も、ID で指定した手は続けて適用する（ゲーム16・17の要望）。
 * ただし公開されたものを知る手がかりを出さない：番号での指定は止める（並びに公開された札が入る）、公開された札の番号を含む ID は
 * 選択肢にないときと同じ文で失敗にする、失敗の文にその段の選択肢を添えない、公開の後の手の出来事と公開の内容を伏せる。
 */
export const previewSequence = (state: GameState, specs: readonly string[], seat: number, startIndex: number, d: GameData = GAME_DATA): Preview => {
  let current = state;
  const steps: Step[] = [];
  const before = visibleCards(state, seat);
  const hiddenCards = new Set<string>();
  let concealed: string | null = null;
  const result = (end: GameState, stopped: string | null, failed: string | null): Preview => ({ specs, steps, start: state, end, stopped, failed, concealed });
  for (const [i, spec] of specs.entries()) {
    const nth = `${i + 1}個目`;
    const deciding = decider(current);
    if (deciding !== seat) {
      return result(current, `${nth}（${spec}）の手前で止めた：選択待ちが P${deciding ?? '-'} に移った（他の席の手は下見しない）`, null);
    }
    if (concealed !== null && /^\d+$/.test(spec)) {
      return result(current, `${nth}（${spec}）の手前で止めた：公開の後の手は番号で指定できない（ID で指定する）`, null);
    }
    let id: string;
    try {
      id = resolveSpec(current, spec, d);
      if (id.split(':').some((part) => hiddenCards.has(part))) throw new PlayError(`選択肢にない指定である：${spec}`);
    } catch (e) {
      const stage = concealed === null ? stageOptionsLine(current, d) : '';
      return result(current, null, `${nth}（${spec}）は選べない：${e instanceof Error ? e.message : String(e)}${stage === '' ? '' : `\n  ${stage}`}`);
    }
    let next: GameState;
    try {
      next = applyMove(current, id, d);
    } catch {
      // オンライン版の伏せた写しでは、他の席の手札など伏せた情報が要る処理に進めない（ゲーム14で「存在しない文明カードである：?」）。
      return result(current, `${nth}（${spec}）からは下見できない（伏せた情報が要る）`, null);
    }
    const hidden = hiddenFuture(current, next);
    if (hidden === 'random') {
      return result(current, `${nth}（${spec}）からは下見できない（${HIDDEN_REASON[hidden]}）`, null);
    }
    // 見込みと増減は公開された中身を使わない（projection.ts は山札・手札の中身を読まない）。
    const step = stepFrom(current, next, startIndex + steps.length + 1, id, d);
    if (hidden === 'reveal') {
      for (const card of newlyRevealed(step, seat, before)) hiddenCards.add(card);
      concealed ??= `${nth}（${spec}）で非公開の情報が公開されたため、公開されたもの・それ以後の出来事は伏せた`;
    }
    steps.push(concealed === null ? step : concealStep(step, seat));
    current = next;
  }
  return result(current, null, null);
};

/** 自分の資源・ワーカー・トラック・得点トラック・手札の枚数の増減の合計。 */
export const resourceDelta = (start: GameState, end: GameState, seat: number): string => {
  const before = snapshot(start)[seat];
  const after = snapshot(end)[seat];
  if (before === undefined || after === undefined) return '';
  const changes: Record<string, number> = {};
  for (const key of DELTA_KEYS) {
    const n = after[key] - before[key];
    if (n !== 0) changes[key] = n;
  }
  return deltaText(changes) || '増減なし';
};

/** 得点の見込み（終了時の能力を含む）の増減と、評価軸ごとの内訳。 */
export const projectionDelta = (start: GameState, end: GameState, seat: number, d: GameData = GAME_DATA): string => {
  const before = projectedScores(start, d).scores.find((s) => s.player === seat);
  const after = projectedScores(end, d).scores.find((s) => s.player === seat);
  if (before === undefined || after === undefined) return '';
  const diff = after.total - before.total;
  const parts = [
    ...(after.base !== before.base ? [`基礎${signed(after.base - before.base)}`] : []),
    ...SCORE_AXES.flatMap((axis) => {
      const n = after.axes[axis] - before.axes[axis];
      return n === 0 ? [] : [`${queries.axisLabel(axis)}${signed(n)}`];
    }),
  ];
  return `${before.total}→${after.total}（${signed(diff)}${parts.length > 0 ? `：${parts.join(' ')}` : ''}）`;
};

const signed = (n: number): string => (n > 0 ? `+${n}` : `${n}`);

/** 適用後に残る選択待ちの見出し（選択肢の一覧は出さない）。 */
const pendingLine = (end: GameState, seat: number): string => {
  const deciding = decider(end);
  if (end.phase === 'over') return '適用後：ゲーム終了';
  if (deciding === null) return '適用後：選択待ちなし';
  return deciding === seat ? `適用後に残る選択待ち：${queries.sceneOf(end).heading}` : `適用後：選択待ちは P${deciding}`;
};

/** --dry-run の出力（1通り）。 */
export const previewOutput = (
  state: GameState,
  specs: readonly string[],
  seat: number,
  startIndex: number,
  d: GameData = GAME_DATA,
  goals: readonly GoalEntry[] = [],
): string => {
  const p = previewSequence(state, specs, seat, startIndex, d);
  if (p.failed !== null && p.steps.length === 0) throw new PlayError(p.failed);
  return [
    `== 下見（記録は変えていない。${p.steps.length}/${specs.length}個を適用）`,
    ...stepLines(p.end, p.steps, seat, d),
    ...(p.failed === null ? [] : [`下見を止めた：${p.failed}`]),
    ...(p.concealed === null ? [] : [p.concealed]),
    ...(p.stopped === null ? [] : [`ここから先は下見できない：${p.stopped}`]),
    `増減: ${resourceDelta(p.start, p.end, seat)}`,
    `見込み: ${projectionDelta(p.start, p.end, seat, d)}`,
    // 登録した全体の目標の足りない数の前後（変化があったものだけ。点には換算しない、指示書 2026-12-09 2-4）。
    ...goalDeltaLines(p.start, p.end, seat, goals, d),
    pendingLine(p.end, seat),
  ].join('\n');
};

/** --or で並べた手順の比べ（最大6通り。ゲーム17の要望で4から増やした）。出来事は省き、手順ごとに増減と見込みを1行ずつ出す。 */
export const MAX_ALTERNATIVES = 6;

export const compareOutput = (
  state: GameState,
  sequences: readonly (readonly string[])[],
  seat: number,
  startIndex: number,
  d: GameData = GAME_DATA,
  goals: readonly GoalEntry[] = [],
): string => {
  if (sequences.length > MAX_ALTERNATIVES) throw new PlayError(`--or で比べられるのは ${MAX_ALTERNATIVES} 通りまでである：${sequences.length}`);
  const lines = [`== 下見の比べ（記録は変えていない。${sequences.length}通り）`];
  sequences.forEach((specs, i) => {
    const head = `案${i + 1} ${specs.join(' ')}`;
    if (specs.length === 0) {
      lines.push(`${head}: 手順が空である`);
      return;
    }
    const p = previewSequence(state, specs, seat, startIndex, d);
    if (p.failed !== null) {
      lines.push(`${head}: ${p.failed}`);
      return;
    }
    lines.push(`${head}${p.stopped === null ? '' : `（${p.steps.length}個まで。${p.stopped}）`}${p.concealed === null ? '' : `（${p.concealed}）`}`);
    lines.push(`  増減: ${resourceDelta(p.start, p.end, seat)}`);
    const goalText = goalDeltaLines(p.start, p.end, seat, goals, d).map((l) => l.replace(/^目標：/, ''));
    lines.push(`  見込み: ${projectionDelta(p.start, p.end, seat, d)}｜${pendingLine(p.end, seat)}${goalText.length > 0 ? `｜目標 ${goalText.join('・')}` : ''}`);
  });
  return lines.join('\n');
};
