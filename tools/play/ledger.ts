// 知見の台帳の検査（指示書 2026-12-08 知見の台帳 5-2）。台帳（docs/playtest/knowledge-ledger.md）の書式、確度と根拠の
// 整合、配布物（knowledge-play.md・strategy.md・openings/）の上限と識別子を確かめ、違反を全件返す。CI には入れない。
//
// 台帳の約束事（指示書 2-2〜2-4）：
// - 「## 対局の一覧」の表の先頭3列は「対局・シード・キャラクター」とする。シードとキャラクターの組が同じ対局は1局と数える。
// - 項目は「### K-<3桁> <見出し>」に続く「- 」の行（8行以内）で書く。「- 種類：… 確度：… 配布：…」の行と「確かめた版：」を持つ。
// - 支持・反例の行には、対局の一覧にある対局の名前（G5・H1 など）を「G5 P0」の形で書く。局全体で判定する項目は「G24 局」と書く。
// - 棄却した項目は「## 棄却」の節に「- K-<3桁> …」の1行で置く。
// - 確度は人数ごとに数える（ユーザー決定 2026-12-14）。「種類：」の行の確度と「支持：」「反例：」の行は3人戦の局で数え、
//   4人戦の局は「- 4人戦：確度：… 支持：G24 P0（…） 反例：…」の1行に書く。人数は対局の一覧のキャラクターの数で決める。

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const KINDS = ['ルールの事実', '戦略', '定石', '注意'] as const;
export const CONFIDENCES = ['仮説', '支持', '定説', '確認済み', '要再確認'] as const;
export const ITEM_MAX_LINES = 8;

/** 配布物の上限（バイト、指示書 1）。openings/ は1ファイルごと。 */
export const DISTRIBUTION_LIMITS: Readonly<Record<string, number>> = {
  'knowledge-play.md': 3072,
  'strategy.md': 4096,
  openings: 1024,
};

export type LedgerItem = {
  readonly id: string;
  readonly title: string;
  readonly lines: readonly string[];
  readonly kind: string | null;
  readonly confidence: string | null;
  readonly support: readonly string[];
  readonly counter: readonly string[];
  readonly checkedVersion: string | null;
  /** 4人戦の確度と支持・反例（「- 4人戦：」の行。なければ null）。 */
  readonly fourPlayer: { readonly confidence: string | null; readonly support: readonly string[]; readonly counter: readonly string[] } | null;
};

export type Ledger = {
  /** 対局の名前 → 独立性の鍵（シードとキャラクターの組）。 */
  readonly games: ReadonlyMap<string, string>;
  /** 対局の名前 → 人数（キャラクターの数）。 */
  readonly players: ReadonlyMap<string, number>;
  readonly items: readonly LedgerItem[];
  /** 棄却の節にある識別子。 */
  readonly rejected: readonly string[];
};

const ID = /K-\d{3}/;
// 席の判定は「G5 P0」、局全体の判定（K-149 など、ユーザー決定 2026-12-14）は「G24 局」と書く。
const GAME_REF = /\b([GH]\d+)\s*(?:P\d|局)/g;

const field = (line: string, name: string): string | null => {
  const m = new RegExp(`${name}：\\s*([^\\s　]+)`).exec(line);
  return m?.[1] ?? null;
};

const gameRefs = (line: string | undefined): string[] => {
  if (line === undefined) return [];
  return [...line.matchAll(GAME_REF)].map((m) => m[1] ?? '');
};

/** 「- 4人戦：確度：… 支持：… 反例：…」の行を読む。 */
const fourPlayerLine = (line: string | undefined): LedgerItem['fourPlayer'] => {
  if (line === undefined) return null;
  const at = line.indexOf('反例：');
  const head = at < 0 ? line : line.slice(0, at);
  const tail = at < 0 ? '' : line.slice(at);
  return { confidence: field(line, '確度'), support: gameRefs(head), counter: gameRefs(tail) };
};

/** 台帳の文を読む。書式の誤りは checkLedger が違反として出す。 */
export const parseLedger = (text: string): Ledger => {
  const games = new Map<string, string>();
  const players = new Map<string, number>();
  const items: LedgerItem[] = [];
  const rejected: string[] = [];
  let section = '';
  let current: { id: string; title: string; lines: string[] } | null = null;
  const flush = (): void => {
    if (current === null) return;
    const lines = current.lines;
    const head = lines.find((l) => l.includes('種類：')) ?? '';
    items.push({
      id: current.id,
      title: current.title,
      lines,
      kind: field(head, '種類'),
      confidence: field(head, '確度'),
      support: gameRefs(lines.find((l) => l.startsWith('- 支持：'))),
      counter: gameRefs(lines.find((l) => l.startsWith('- 反例：'))),
      checkedVersion: field(lines.find((l) => l.includes('確かめた版：')) ?? '', '確かめた版'),
      fourPlayer: fourPlayerLine(lines.find((l) => l.startsWith('- 4人戦：'))),
    });
    current = null;
  };
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    if (line.startsWith('## ')) {
      flush();
      section = line.slice(3).trim();
      continue;
    }
    if (line.startsWith('### ')) {
      flush();
      const m = /^###\s+(\S+)\s*(.*)$/.exec(line);
      current = { id: m?.[1] ?? '', title: m?.[2] ?? '', lines: [] };
      continue;
    }
    if (current !== null) {
      if (line.startsWith('- ')) current.lines.push(line);
      continue;
    }
    if (section.startsWith('対局の一覧') && line.startsWith('|')) {
      const cells = line.split('|').slice(1, -1).map((c) => c.trim());
      const [name, seed, characters] = cells;
      if (name === undefined || !/^[GH]\d+$/.test(name)) continue;
      const list = (characters ?? '').split(/[・、,\s]+/).filter((c) => c !== '');
      games.set(name, `${seed ?? ''}|${[...list].sort().join('・')}`);
      players.set(name, list.length);
      continue;
    }
    if (section.startsWith('棄却') && line.startsWith('- ')) {
      const m = ID.exec(line);
      if (m !== null) rejected.push(m[0]);
    }
  }
  flush();
  return { games, players, items, rejected };
};

/** 支持・反例の対局を、独立した局の数にする（同じシードとキャラクターの組は1局）。 */
export const independentCount = (ledger: Ledger, refs: readonly string[]): number =>
  new Set(refs.map((g) => ledger.games.get(g) ?? g)).size;

export type Distribution = { readonly name: string; readonly text: string; readonly limit: number };

/** 確度と支持・反例の局の数の規則（人数ごとに同じ規則で数える）。 */
const countRule = (ledger: Ledger, at: string, confidence: string | null, supportRefs: readonly string[], counterRefs: readonly string[]): string[] => {
  const support = independentCount(ledger, supportRefs);
  const counter = independentCount(ledger, counterRefs);
  if (confidence === '支持' && !(support >= 2 && support > counter)) {
    return [`${at}：支持には独立した2局以上の支持が要り、反例より多いこと（支持 ${support}・反例 ${counter}）`];
  }
  if (confidence === '定説' && !(support >= 3 && counter === 0)) {
    return [`${at}：定説には独立した3局以上の支持と反例なしが要る（支持 ${support}・反例 ${counter}）`];
  }
  if (confidence === '棄却' && !(counter >= 2 && counter >= support)) {
    return [`${at}：棄却には独立した2局以上の反例が要り、反例が支持の数以上であること（支持 ${support}・反例 ${counter}）`];
  }
  return [];
};

/** 台帳と配布物を検査し、違反の文を返す（空なら違反なし）。 */
export const checkLedger = (ledgerText: string, distributions: readonly Distribution[]): string[] => {
  const ledger = parseLedger(ledgerText);
  const out: string[] = [];
  const seen = new Map<string, number>();
  for (const id of [...ledger.items.map((i) => i.id), ...ledger.rejected]) seen.set(id, (seen.get(id) ?? 0) + 1);
  for (const [id, n] of seen) if (n > 1) out.push(`${id}：識別子が ${n} 回ある`);
  for (const item of ledger.items) {
    const at = `${item.id}`;
    if (!/^K-\d{3}$/.test(item.id)) out.push(`${at}：識別子は K- と3桁にすること`);
    if (item.lines.length > ITEM_MAX_LINES) out.push(`${at}：${item.lines.length} 行ある（${ITEM_MAX_LINES} 行以内）`);
    if (item.kind === null || !(KINDS as readonly string[]).includes(item.kind)) out.push(`${at}：種類が決まった語でない（${item.kind ?? 'なし'}）`);
    if (item.confidence === null || !(CONFIDENCES as readonly string[]).includes(item.confidence)) {
      out.push(`${at}：確度が決まった語でない（${item.confidence ?? 'なし'}）`);
    }
    if (item.checkedVersion === null) out.push(`${at}：確かめた版がない`);
    const isFact = item.kind === 'ルールの事実';
    if (isFact && item.confidence !== '確認済み' && item.confidence !== '要再確認') out.push(`${at}：ルールの事実の確度は確認済みか要再確認にすること`);
    if (!isFact && item.confidence === '確認済み') out.push(`${at}：確認済みはルールの事実にだけ使う`);
    for (const g of [...item.support, ...item.counter]) if (!ledger.games.has(g)) out.push(`${at}：対局の一覧にない対局 ${g}`);
    for (const g of [...item.support, ...item.counter]) {
      if (ledger.players.get(g) === 4) out.push(`${at}：4人戦の対局 ${g} は「- 4人戦：」の行に書くこと（確度は人数ごとに数える）`);
    }
    out.push(...countRule(ledger, at, item.confidence, item.support, item.counter));
    const four = item.fourPlayer;
    if (four !== null) {
      const at4 = `${at}（4人戦）`;
      // 4人戦の行は棄却も書ける（人数ごとに棄却する、ユーザー決定 2026-12-25）。
      const fourOk = four.confidence !== null && four.confidence !== '確認済み' && ((CONFIDENCES as readonly string[]).includes(four.confidence) || four.confidence === '棄却');
      if (!fourOk) out.push(`${at4}：確度が決まった語でない（${four.confidence ?? 'なし'}。確認済みは使わない）`);
      for (const g of [...four.support, ...four.counter]) {
        if (!ledger.games.has(g)) out.push(`${at4}：対局の一覧にない対局 ${g}`);
        else if (ledger.players.get(g) !== 4) out.push(`${at4}：4人戦でない対局 ${g} を書いている`);
      }
      out.push(...countRule(ledger, at4, four.confidence, four.support, four.counter));
    }
  }
  const byId = new Map(ledger.items.map((i) => [i.id, i]));
  for (const dist of distributions) {
    const bytes = Buffer.byteLength(dist.text, 'utf8');
    if (bytes > dist.limit) out.push(`${dist.name}：${bytes} バイト（上限 ${dist.limit}）`);
    for (const line of dist.text.split('\n')) {
      for (const m of line.matchAll(/K-\d{3}/g)) {
        const id = m[0];
        const item = byId.get(id);
        if (ledger.rejected.includes(id)) out.push(`${dist.name}：棄却した ${id} を載せている`);
        else if (item === undefined) out.push(`${dist.name}：台帳にない ${id}`);
        else if (item.confidence === '要再確認') out.push(`${dist.name}：要再確認の ${id} を載せている`);
        else if (item.confidence === '仮説' && !line.includes('（仮説）')) out.push(`${dist.name}：仮説の ${id} の行に「（仮説）」がない`);
      }
    }
  }
  return out;
};

/** docs/playtest/ の台帳と配布物を読んで検査する。 */
export const ledgerCheck = (dir: string): string[] => {
  const ledgerPath = join(dir, 'knowledge-ledger.md');
  if (!existsSync(ledgerPath)) return [`台帳がない：${ledgerPath}`];
  const read = (p: string): string => readFileSync(p, 'utf8');
  const dists: Distribution[] = [];
  for (const name of ['knowledge-play.md', 'strategy.md']) {
    const p = join(dir, name);
    if (existsSync(p)) dists.push({ name, text: read(p), limit: DISTRIBUTION_LIMITS[name] ?? 0 });
    else dists.push({ name, text: '', limit: 0 });
  }
  const openings = join(dir, 'openings');
  if (existsSync(openings)) {
    for (const f of readdirSync(openings).filter((x) => x.endsWith('.md')).sort()) {
      dists.push({ name: `openings/${f}`, text: read(join(openings, f)), limit: DISTRIBUTION_LIMITS.openings ?? 0 });
    }
  }
  const missing = dists.filter((x) => x.limit === 0).map((x) => `配布物がない：${x.name}`);
  return [...missing, ...checkLedger(read(ledgerPath), dists.filter((x) => x.limit > 0))];
};
