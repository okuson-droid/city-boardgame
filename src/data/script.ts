// 効果スクリプトの型と型検査（docs/effect-commands.md、指示書 3-3）。
// 効果は「能力（いつ発動するか）」と「命令（何をするか）」の2層で書く。

import type { Action, Building, CivTag, ScoreAxis, Terrain } from './types.ts';
import { ACTIONS, BUILDINGS, CIV_TAGS, SCORE_AXES, TERRAINS } from './types.ts';

// ---------------------------------------------------------------------------
// 指標と条件
// ---------------------------------------------------------------------------

export const SIMPLE_METRICS = [
  'regularWorkers',
  'tempWorkers',
  'landTiles',
  'freeLandTiles',
  'buildings',
  'maxedBuildingTypes',
  'houses',
  'militaryLevel',
  'infraLevel',
  'militaryTokens',
  'goldProduction',
  'materialProduction',
  'repelLine',
  'defenseLine',
  'repelShortfall',
  'playedCivCards',
  'spiritAdjacency',
  'buildingTypes',
  'freeLandTerrains',
  /** 手札の枚数（ユーザー決定 2026-11-22、特別な市民カード「手品師」）。 */
  'handCards',
  /** 持っている特別な市民カードの枚数（ユーザー決定 2026-11-27）。 */
  'specialCitizens',
  /** 自分が達成を宣言した計画都市の数（ユーザー決定 2026-11-27）。 */
  'plannedCitiesAchieved',
] as const;
export type SimpleMetric = (typeof SIMPLE_METRICS)[number];

/**
 * 指標。建物の種類・地形・分類を伴う指標は「名前:引数」で書く。
 * tagsOf はプレイ済みの文明カードのうちその分類のタグを持つ枚数で、プレイ中の自身を含む（ユーザー決定 2026-11-06）。
 */
/**
 * campsWithAdjacentBuildings:N は、隣接する6マスに建物が N 軒以上ある飯場の数（ユーザー決定 2026-11-22、特別な市民カード「現場監督」）。
 */
export type Metric =
  | SimpleMetric
  | `buildingsOfType:${Building}`
  | `buildingsOnTerrain:${Terrain}`
  | `tagsOf:${CivTag}`
  | `campsWithAdjacentBuildings:${number}`;

export type Amount = number | { readonly count: Metric; readonly per: number; readonly times: number };

export type Condition = {
  readonly left: Metric;
  readonly op: '>=' | '<';
  readonly right: number | Metric;
};

// ---------------------------------------------------------------------------
// 命令
// ---------------------------------------------------------------------------

export const GAIN_RESOURCES = [
  'gold',
  'materials',
  'militaryTokens',
  'tempWorkers',
  'regularWorkers',
  'goldProduction',
  'materialProduction',
  'drawCivCards',
  'specialCitizen',
  'points',
] as const;
export type GainResource = (typeof GAIN_RESOURCES)[number];

export type Command =
  | { readonly op: 'gain'; readonly res: GainResource; readonly amount: Amount; readonly axis?: ScoreAxis }
  | { readonly op: 'raise'; readonly track: 'military' | 'infra'; readonly amount: Amount }
  | {
      readonly op: 'placeTiles';
      readonly count: number;
      readonly tile: 'match' | 'any' | Terrain;
      /** true なら異なる種類の土地タイルだけを置く（文明カード「異なる種類の土地タイルを4枚まで」）。 */
      readonly distinct?: boolean;
      /** true なら途中で（0枚でも）配置を終えられる（「〜枚まで」）。 */
      readonly upTo?: boolean;
      /** その地形のマスにだけ置く（文明カード「山岳タイル1枚を置く」。種類は地形と同じ、4-2-2）。 */
      readonly onTerrain?: Terrain;
    }
  | {
      readonly op: 'build';
      readonly max: number;
      /** true なら 0軒も選べる（「〜軒まで」）。false なら建てられる限り max 軒を建てる。 */
      readonly upTo: boolean;
      readonly buildings: readonly Building[] | null;
      readonly terrain: Terrain | null;
      readonly payGold: boolean;
      readonly payMaterials: boolean;
    }
  | {
      readonly op: 'playCard';
      readonly count: number;
      readonly free: boolean;
      /** true なら途中で（0枚でも）プレイを終えられる（「〜枚までプレイする」「プレイしてもよい」）。 */
      readonly upTo?: boolean;
    }
  | { readonly op: 'expeditionRewards'; readonly count: number }
  | { readonly op: 'chooseOne'; readonly options: readonly (readonly Command[])[] }
  | { readonly op: 'if'; readonly cond: Condition; readonly then: readonly Command[] }
  | { readonly op: 'copyAction' }
  /** 同じ効果の選択を伴う命令をすべて処理した後に処理する（文明カード「繁栄」の「建設した住宅を含めて数える」）。 */
  | { readonly op: 'later'; readonly do: readonly Command[] }
  /** 建物を盤面ではなくこのカードの上に建てる（文明カード「移動住宅」）。建物の数・上限・建設時の効果には数える。 */
  | { readonly op: 'buildOnCard'; readonly building: Building; readonly count: number }
  /** 手札を max 枚まで捨て、捨てた枚数だけトラックを上げる（文明カード「兵法」）。 */
  | { readonly op: 'discardRaise'; readonly max: number; readonly track: 'military' | 'infra' }
  | { readonly op: 'drawPlannedCity'; readonly count: number }
  | { readonly op: 'spiritPlace' }
  | { readonly op: 'heroStart' }
  /** 手札から count 枚を選んで捨てる（ユーザー決定 2026-11-22、特別な市民カード「司書」「手品師」）。手札が足りなければあるだけ捨てる。 */
  | { readonly op: 'discard'; readonly count: number }
  /**
   * pay を払って gain を得る交換を、好きな回数（0回を含む）行う（ユーザー決定 2026-11-22、特別な市民カード「宝石商」）。
   * 回数は払える数まで。max があれば max 回まで。
   */
  | {
      readonly op: 'exchange';
      readonly pay: { readonly res: ExchangeResource; readonly amount: number };
      readonly gain: { readonly res: ExchangeResource; readonly amount: number };
      readonly max?: number;
    };

/** 交換（exchange）で払う・得る資源。 */
export const EXCHANGE_RESOURCES = ['gold', 'materials', 'militaryTokens'] as const;
export type ExchangeResource = (typeof EXCHANGE_RESOURCES)[number];

export const COMMAND_OPS = [
  'gain',
  'raise',
  'placeTiles',
  'build',
  'playCard',
  'expeditionRewards',
  'chooseOne',
  'if',
  'copyAction',
  'later',
  'buildOnCard',
  'discardRaise',
  'drawPlannedCity',
  'spiritPlace',
  'heroStart',
  'discard',
  'exchange',
] as const;
export type CommandOp = (typeof COMMAND_OPS)[number];

// ---------------------------------------------------------------------------
// 能力
// ---------------------------------------------------------------------------

export const EVENT_NAMES = [
  'tilePlaced',
  'cardPlayed',
  'actionExecuted',
  'built',
  'workerGained',
  'raid',
  /** アクションの処理（途中で起きた効果を含む）をすべて終えた時。 */
  'actionFinished',
  /** トラックが1上がった時。上限で上がらなかった分は起きない。 */
  'trackRaised',
  /** 特別な市民カードを獲得した時（ユーザー決定 2026-12-05、特別な市民カード「顔役」）。excludeSelf でそのカード自身の獲得を除く。 */
  'specialCitizenAcquired',
] as const;
export type EventName = (typeof EVENT_NAMES)[number];

export type EventFilter = {
  readonly terrain?: Terrain;
  readonly tag?: string;
  /** いずれかの分類を持つ文明カード（文明カード018「音楽・文学・美術タグのいずれかを持つ」）。 */
  readonly tags?: readonly CivTag[];
  readonly excludeSelf?: boolean;
  readonly tier?: 'normal' | 'upper' | 'top';
  /** actionExecuted をアクションの種類で絞る（文明カード「研究アクション実行後」）。 */
  readonly action?: Action;
  readonly building?: Building;
  /** built：この建物以外（文明カード「住宅以外の建物を建設する度に」）。 */
  readonly exceptBuilding?: Building;
  /** actionFinished：そのアクションの処理中に建てた建物の条件。only は他の建物を建てていないこと。 */
  readonly builtDuring?: { readonly building: Building; readonly min: number; readonly max?: number; readonly only?: boolean };
  /** trackRaised：トラック。 */
  readonly track?: 'military' | 'infra';
  /** true なら、どのプレイヤーの出来事にも反応する（文明カード「いずれかのプレイヤーが」）。 */
  readonly anyPlayer?: boolean;
  readonly kind?: 'regular' | 'temp';
  readonly result?: 'defenseFailed' | 'defended' | 'repelled';
  /** 出来事の後にこの条件を満たすときだけ発動する（聖女の「10人になった時」）。 */
  readonly cond?: Condition;
};

export type Modifier =
  | { readonly kind: 'buildCost'; readonly building: Building; readonly materials: number }
  | { readonly kind: 'pioneerMismatchExtra'; readonly value: number }
  | { readonly kind: 'regularWorkersImmediate' }
  | { readonly kind: 'goldPointsMultiplier'; readonly value: number }
  | { readonly kind: 'natureParkPoints'; readonly table: Readonly<Record<string, number>> }
  | {
      readonly kind: 'expeditionRewards';
      readonly add: readonly { readonly level: number; readonly command: Command }[];
    }
  | { readonly kind: 'noBuildOnSpiritLand' }
  /** 遠征報酬の土地タイルを地形と異なる種類でも置ける（文明カード「強行軍」）。 */
  | { readonly kind: 'expeditionTilesAnyTerrain' }
  /** 軍事力トークンを払うとき、トークン1つの代わりに gold 金を払ってよい（文明カード「傭兵団」）。 */
  | { readonly kind: 'tokensByGold'; readonly gold: number }
  /** 自分の襲撃の処理を行わないことを選べる（文明カード「雲隠れ」）。 */
  | { readonly kind: 'skipRaid' }
  /** 防衛失敗で点数を失わない（文明カード「名誉ある犠牲」）。 */
  | { readonly kind: 'noRaidPointLoss' }
  /** 遠征アクションで同じ報酬を選べる回数の上限（文明カード「特別任務」）。 */
  | { readonly kind: 'expeditionSameReward'; readonly maxSame: Readonly<Record<'normal' | 'upper' | 'top', number>> }
  /**
   * 建物を建てた時の地形ボーナス（params.buildings.terrainBonus）を value 倍にする。exceptBuilding の建物は除く
   * （ユーザー決定 2026-11-22、特別な市民カード「地質学者」）。
   */
  | { readonly kind: 'terrainBonusMultiplier'; readonly value: number; readonly exceptBuilding?: Building }
  /**
   * 遠征アクションで選べる報酬の数を value 増やす。段ごとの選べる数（params.actions.expedition.selection）に足す
   * （ユーザー決定 2026-12-05、特別な市民カード「一番槍」）。
   */
  | { readonly kind: 'expeditionExtraPicks'; readonly value: number };

export const MODIFIER_KINDS = [
  'buildCost',
  'pioneerMismatchExtra',
  'regularWorkersImmediate',
  'goldPointsMultiplier',
  'natureParkPoints',
  'expeditionRewards',
  'noBuildOnSpiritLand',
  'expeditionTilesAnyTerrain',
  'tokensByGold',
  'skipRaid',
  'noRaidPointLoss',
  'expeditionSameReward',
  'terrainBonusMultiplier',
  'expeditionExtraPicks',
] as const;

export type Ability =
  | { readonly ability: 'onPlay' | 'onAcquire' | 'setup' | 'firstTurnStart' | 'gameEnd'; readonly do: readonly Command[] }
  | {
      readonly ability: 'on';
      readonly event: EventName;
      readonly filter: EventFilter;
      readonly do: readonly Command[];
      /** N回に1回発動する（学者の「3枚プレイするごとに」）。 */
      readonly every?: number;
      /** ゲーム中1回だけ発動する。 */
      readonly once?: boolean;
      /** 1ラウンドに1回だけ発動する（ユーザー決定 2026-11-27）。 */
      readonly oncePerRound?: boolean;
    }
  | {
      readonly ability: 'freeAction';
      readonly pay: { readonly res: 'gold' | 'materials'; readonly amount: number } | null;
      readonly require: Condition | null;
      readonly oncePerRound: boolean;
      readonly do: readonly Command[];
    }
  | { readonly ability: 'actionSpace'; readonly workers: number; readonly do: readonly Command[] }
  | { readonly ability: 'modifier'; readonly modifier: Modifier };

export type Script = readonly Ability[];

export const ABILITY_NAMES = [
  'onPlay',
  'onAcquire',
  'setup',
  'firstTurnStart',
  'gameEnd',
  'on',
  'freeAction',
  'actionSpace',
  'modifier',
] as const;

// ---------------------------------------------------------------------------
// 型検査
// ---------------------------------------------------------------------------

export class ScriptError extends Error {
  constructor(path: string, message: string) {
    super(`${path}：${message}`);
    this.name = 'ScriptError';
  }
}

type Obj = Readonly<Record<string, unknown>>;

const fail = (path: string, message: string): never => {
  throw new ScriptError(path, message);
};

const obj = (v: unknown, path: string): Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : fail(path, 'オブジェクトでなければならない');

const arr = (v: unknown, path: string): readonly unknown[] => (Array.isArray(v) ? v : fail(path, '配列でなければならない'));

const int = (v: unknown, path: string, allowNegative = false): number =>
  typeof v === 'number' && Number.isInteger(v) && (allowNegative || v >= 0)
    ? v
    : fail(path, `${allowNegative ? '' : '0以上の'}整数でなければならない（実際は ${String(v)}）`);

const bool = (v: unknown, path: string): boolean => (typeof v === 'boolean' ? v : fail(path, '真偽値でなければならない'));

const oneOf = <T extends string>(values: readonly T[], v: unknown, path: string): T =>
  values.find((x) => x === v) ?? fail(path, `${values.join('・')} のいずれかでなければならない（実際は ${String(v)}）`);

const optional = <T>(o: Obj, key: string, read: (v: unknown, p: string) => T, path: string): { [k: string]: T } =>
  key in o && o[key] !== undefined ? { [key]: read(o[key], `${path}.${key}`) } : {};

export const readMetric = (v: unknown, path: string): Metric => {
  if (typeof v !== 'string') {
    return fail(path, '指標は文字列でなければならない');
  }
  const [name, arg] = v.split(':');
  if (name === 'buildingsOfType') {
    oneOf(BUILDINGS, arg, path);
    return v as Metric;
  }
  if (name === 'buildingsOnTerrain') {
    oneOf(TERRAINS, arg, path);
    return v as Metric;
  }
  if (name === 'tagsOf') {
    oneOf(CIV_TAGS, arg, path);
    return v as Metric;
  }
  if (name === 'campsWithAdjacentBuildings') {
    const n = Number(arg);
    if (!Number.isInteger(n) || n < 1 || n > 6) fail(path, '隣接する建物の数は1〜6でなければならない');
    return v as Metric;
  }
  return oneOf(SIMPLE_METRICS, v, path);
};

const readAmount = (v: unknown, path: string): Amount => {
  if (typeof v === 'number') {
    return int(v, path, true);
  }
  const o = obj(v, path);
  return {
    count: readMetric(o['count'], `${path}.count`),
    per: int(o['per'], `${path}.per`) || fail(`${path}.per`, '1以上でなければならない'),
    times: int(o['times'], `${path}.times`, true),
  };
};

export const readCondition = (v: unknown, path: string): Condition => {
  const o = obj(v, path);
  const right = o['right'];
  return {
    left: readMetric(o['left'], `${path}.left`),
    op: oneOf(['>=', '<'] as const, o['op'], `${path}.op`),
    right: typeof right === 'number' ? int(right, `${path}.right`, true) : readMetric(right, `${path}.right`),
  };
};

const readCommands = (v: unknown, path: string): Command[] => arr(v, path).map((c, i) => readCommand(c, `${path}[${i}]`));

const readNullableList = <T extends string>(values: readonly T[], v: unknown, path: string): T[] | null =>
  v === null ? null : arr(v, path).map((x, i) => oneOf(values, x, `${path}[${i}]`));

export const readCommand = (v: unknown, path: string): Command => {
  const o = obj(v, path);
  const op = oneOf(COMMAND_OPS, o['op'], `${path}.op`);
  const p = (key: string): string => `${path}.${key}`;
  switch (op) {
    case 'gain':
      return {
        op,
        res: oneOf(GAIN_RESOURCES, o['res'], p('res')),
        amount: readAmount(o['amount'], p('amount')),
        ...optional(o, 'axis', (x, q) => oneOf(SCORE_AXES, x, q), path),
      };
    case 'raise':
      return {
        op,
        track: oneOf(['military', 'infra'] as const, o['track'], p('track')),
        amount: readAmount(o['amount'], p('amount')),
      };
    case 'placeTiles': {
      const tile = o['tile'];
      return {
        op,
        count: int(o['count'], p('count')),
        tile: tile === 'match' || tile === 'any' ? tile : oneOf(TERRAINS, tile, p('tile')),
        ...optional(o, 'distinct', bool, path),
        ...optional(o, 'upTo', bool, path),
        ...optional(o, 'onTerrain', (x, q) => oneOf(TERRAINS, x, q), path),
      };
    }
    case 'build':
      return {
        op,
        max: int(o['max'], p('max')),
        upTo: bool(o['upTo'], p('upTo')),
        buildings: readNullableList(BUILDINGS, o['buildings'], p('buildings')),
        terrain: o['terrain'] === null ? null : oneOf(TERRAINS, o['terrain'], p('terrain')),
        payGold: bool(o['payGold'], p('payGold')),
        payMaterials: bool(o['payMaterials'], p('payMaterials')),
      };
    case 'playCard':
      return {
        op,
        count: int(o['count'], p('count')),
        free: bool(o['free'], p('free')),
        ...optional(o, 'upTo', bool, path),
      };
    case 'expeditionRewards':
      return { op, count: int(o['count'], p('count')) };
    case 'chooseOne':
      return { op, options: arr(o['options'], p('options')).map((x, i) => readCommands(x, `${p('options')}[${i}]`)) };
    case 'if':
      return { op, cond: readCondition(o['cond'], p('cond')), then: readCommands(o['then'], p('then')) };
    case 'drawPlannedCity':
      return { op, count: int(o['count'], p('count')) };
    case 'later':
      return { op, do: readCommands(o['do'], p('do')) };
    case 'buildOnCard':
      return { op, building: oneOf(BUILDINGS, o['building'], p('building')), count: int(o['count'], p('count')) };
    case 'discardRaise':
      return { op, max: int(o['max'], p('max')), track: oneOf(['military', 'infra'] as const, o['track'], p('track')) };
    case 'discard':
      return { op, count: int(o['count'], p('count')) || fail(p('count'), '1以上でなければならない') };
    case 'exchange': {
      const side = (key: 'pay' | 'gain') => {
        const s = obj(o[key], p(key));
        return {
          res: oneOf(EXCHANGE_RESOURCES, s['res'], `${p(key)}.res`),
          amount: int(s['amount'], `${p(key)}.amount`) || fail(`${p(key)}.amount`, '1以上でなければならない'),
        };
      };
      return { op, pay: side('pay'), gain: side('gain'), ...optional(o, 'max', int, path) };
    }
    case 'copyAction':
    case 'spiritPlace':
    case 'heroStart':
      return { op };
  }
};

const readFilter = (v: unknown, path: string): EventFilter => {
  const o = obj(v, path);
  return {
    ...optional(o, 'terrain', (x, q) => oneOf(TERRAINS, x, q), path),
    ...optional(o, 'tag', (x, q) => (typeof x === 'string' ? x : fail(q, '文字列でなければならない')), path),
    ...optional(o, 'tags', (x, q) => arr(x, q).map((t, i) => oneOf(CIV_TAGS, t, `${q}[${i}]`)), path),
    ...optional(o, 'excludeSelf', bool, path),
    ...optional(o, 'tier', (x, q) => oneOf(['normal', 'upper', 'top'] as const, x, q), path),
    ...optional(o, 'action', (x, q) => oneOf(ACTIONS, x, q), path),
    ...optional(o, 'building', (x, q) => oneOf(BUILDINGS, x, q), path),
    ...optional(o, 'exceptBuilding', (x, q) => oneOf(BUILDINGS, x, q), path),
    ...optional(
      o,
      'builtDuring',
      (x, q) => {
        const b = obj(x, q);
        return {
          building: oneOf(BUILDINGS, b['building'], `${q}.building`),
          min: int(b['min'], `${q}.min`),
          ...optional(b, 'max', int, q),
          ...optional(b, 'only', bool, q),
        };
      },
      path,
    ),
    ...optional(o, 'track', (x, q) => oneOf(['military', 'infra'] as const, x, q), path),
    ...optional(o, 'anyPlayer', bool, path),
    ...optional(o, 'kind', (x, q) => oneOf(['regular', 'temp'] as const, x, q), path),
    ...optional(o, 'result', (x, q) => oneOf(['defenseFailed', 'defended', 'repelled'] as const, x, q), path),
    ...optional(o, 'cond', readCondition, path),
  };
};

const readModifier = (v: unknown, path: string): Modifier => {
  const o = obj(v, path);
  const kind = oneOf(MODIFIER_KINDS, o['kind'], `${path}.kind`);
  switch (kind) {
    case 'buildCost':
      return {
        kind,
        building: oneOf(BUILDINGS, o['building'], `${path}.building`),
        materials: int(o['materials'], `${path}.materials`, true),
      };
    case 'pioneerMismatchExtra':
    case 'goldPointsMultiplier':
      return { kind, value: int(o['value'], `${path}.value`) };
    case 'natureParkPoints': {
      const table = obj(o['table'], `${path}.table`);
      return {
        kind,
        table: Object.fromEntries(Object.entries(table).map(([k, x]) => [k, int(x, `${path}.table.${k}`)])),
      };
    }
    case 'expeditionRewards':
      return {
        kind,
        add: arr(o['add'], `${path}.add`).map((x, i) => {
          const a = obj(x, `${path}.add[${i}]`);
          return { level: int(a['level'], `${path}.add[${i}].level`), command: readCommand(a['command'], `${path}.add[${i}].command`) };
        }),
      };
    case 'tokensByGold':
      return { kind, gold: int(o['gold'], `${path}.gold`) || fail(`${path}.gold`, '1以上でなければならない') };
    case 'expeditionSameReward': {
      const table = obj(o['maxSame'], `${path}.maxSame`);
      const tier = (t: 'normal' | 'upper' | 'top'): number => int(table[t], `${path}.maxSame.${t}`) || fail(`${path}.maxSame.${t}`, '1以上でなければならない');
      return { kind, maxSame: { normal: tier('normal'), upper: tier('upper'), top: tier('top') } };
    }
    case 'expeditionExtraPicks':
      return { kind, value: int(o['value'], `${path}.value`) || fail(`${path}.value`, '1以上でなければならない') };
    case 'terrainBonusMultiplier':
      return {
        kind,
        value: int(o['value'], `${path}.value`) || fail(`${path}.value`, '1以上でなければならない'),
        ...optional(o, 'exceptBuilding', (x, q) => oneOf(BUILDINGS, x, q), path),
      };
    case 'regularWorkersImmediate':
    case 'noBuildOnSpiritLand':
    case 'expeditionTilesAnyTerrain':
    case 'skipRaid':
    case 'noRaidPointLoss':
      return { kind };
  }
};

export const readAbility = (v: unknown, path: string): Ability => {
  const o = obj(v, path);
  const ability = oneOf(ABILITY_NAMES, o['ability'], `${path}.ability`);
  const p = (key: string): string => `${path}.${key}`;
  switch (ability) {
    case 'onPlay':
    case 'onAcquire':
    case 'setup':
    case 'firstTurnStart':
    case 'gameEnd':
      return { ability, do: readCommands(o['do'], p('do')) };
    case 'on':
      return {
        ability,
        event: oneOf(EVENT_NAMES, o['event'], p('event')),
        filter: readFilter(o['filter'] ?? {}, p('filter')),
        do: readCommands(o['do'], p('do')),
        ...optional(o, 'every', (x, q) => int(x, q), path),
        ...optional(o, 'once', bool, path),
        ...optional(o, 'oncePerRound', bool, path),
      };
    case 'freeAction': {
      const pay = o['pay'];
      return {
        ability,
        pay:
          pay === null || pay === undefined
            ? null
            : {
                res: oneOf(['gold', 'materials'] as const, obj(pay, p('pay'))['res'], `${p('pay')}.res`),
                amount: int(obj(pay, p('pay'))['amount'], `${p('pay')}.amount`),
              },
        require: o['require'] === null || o['require'] === undefined ? null : readCondition(o['require'], p('require')),
        oncePerRound: bool(o['oncePerRound'], p('oncePerRound')),
        do: readCommands(o['do'], p('do')),
      };
    }
    case 'actionSpace':
      return { ability, workers: int(o['workers'], p('workers')), do: readCommands(o['do'], p('do')) };
    case 'modifier':
      return { ability, modifier: readModifier(o['modifier'], p('modifier')) };
  }
};

export const readScript = (v: unknown, path: string): Script => arr(v, path).map((a, i) => readAbility(a, `${path}[${i}]`));
