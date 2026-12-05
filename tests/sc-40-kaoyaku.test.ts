// 特別な市民カード40「顔役 ハタオリドリ」（ユーザー決定 2026-12-05）。
// 固定したテストのデータにはないため、いまの src/data/special_citizens.json から読んだカードを足して検査する。
// 点と資材の値はデータから読み、テストに書かない。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GAME_DATA, type GameData } from '../src/data/index.ts';
import { parseSpecialCitizens } from '../src/data/validate.ts';
import { emit } from '../src/game/core.ts';
import { onSpecialCitizenAcquired } from '../src/game/effects.ts';
import type { GameState } from '../src/game/types.ts';
import { edit, firstTurn, me, withoutCharacters } from './helpers/game.ts';

const live = parseSpecialCitizens(JSON.parse(readFileSync('src/data/special_citizens.json', 'utf8')) as unknown);
const card = live.find((c) => c.id === '40')!;
const d: GameData = { ...GAME_DATA, specialCitizens: [...GAME_DATA.specialCitizens.filter((c) => c.id !== '40'), card] };

const acquire = (s: GameState, id: string): GameState =>
  edit(s, (state, p) => {
    p.specialCitizens.push(id);
    emit(state, d, { type: 'specialCitizen', player: p.index, card: id });
    onSpecialCitizenAcquired(state, d, p, id);
  });

describe('特別な市民カード40 顔役（ユーザー決定 2026-12-05）', () => {
  it('獲得時に持っている枚数に応じて点を得て、自分の獲得では資材を得ない。以後の獲得で資材を得る', () => {
    // rules.md v0.8 9-3（特別な市民カード）への追加
    const s0 = edit(withoutCharacters(firstTurn()), (_, p) => {
      p.specialCitizens = ['01'];
    });
    const s1 = acquire(s0, '40');
    expect(me(s1).score).toBeGreaterThan(me(s0).score);
    expect(me(s1).materials).toBe(me(s0).materials);
    const s2 = acquire(s1, '02');
    expect(me(s2).materials).toBeGreaterThan(me(s1).materials);
  });
});
