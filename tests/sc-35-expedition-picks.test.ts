// 特別な市民カード35「一番槍 カブト」：遠征アクションで選べる報酬の数を増やす（ユーザー決定 2026-12-05）。
// 補正の値はいまのデータに頼らず、テストで定めたカードで確かめる。
import { describe, expect, it } from 'vitest';
import { GAME_DATA, type GameData } from '../src/data/index.ts';
import { parseSpecialCitizens } from '../src/data/validate.ts';
import { expeditionPickTotal } from '../src/game/actions.ts';
import { describeScript } from '../src/game/icons.ts';
import { edit, firstTurn, me, withoutCharacters } from './helpers/game.ts';

const card = parseSpecialCitizens({
  provisional: false,
  cards: [
    {
      id: '35',
      name: '一番槍 カブト',
      effects: [],
      revisedEffects: [],
      open_issues: [],
      provisional: false,
      script: [{ ability: 'modifier', modifier: { kind: 'expeditionExtraPicks', value: 1 } }],
    },
  ],
} as unknown)[0]!;
const d: GameData = {
  ...GAME_DATA,
  specialCitizens: [...GAME_DATA.specialCitizens.filter((c) => c.id !== card.id), card],
};
const base = (tier: 'normal' | 'upper' | 'top'): number => {
  const s = d.params.actions.expedition.selection[tier];
  return s.mode === 'distinct' ? s.max : s.total;
};

describe('遠征で選べる報酬の数の補正（ユーザー決定 2026-12-05）', () => {
  it('持っていれば、どの段でも選べる数が1増える', () => {
    // rules.md v0.8 6-3-6-6（選択数）への追加
    const without = withoutCharacters(firstTurn());
    const withCard = edit(without, (_, p) => {
      p.specialCitizens = ['35'];
    });
    for (const tier of ['normal', 'upper', 'top'] as const) {
      expect(expeditionPickTotal(d, me(without), tier)).toBe(base(tier));
      expect(expeditionPickTotal(d, me(withCard), tier)).toBe(base(tier) + 1);
    }
  });

  it('効果の文に選べる数が増えることを書く', () => {
    // rules.md v0.8 6-3-6-6
    expect(describeScript(card.script).join('')).toContain('選べる報酬の数を1増やす');
  });
});
