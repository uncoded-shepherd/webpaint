import { afterEach, describe, expect, it, vi } from 'vitest';
import { SAME_PAGE, inUnit, lastPage, pageWords, paperOf, rememberPage } from '../src/io/paper.ts';

const custom = (width: string, height: string, unit: 'in' | 'mm' = 'in') =>
  paperOf({ ...SAME_PAGE, size: 'custom', width, height, unit }, true, 2);

describe('the page of a PDF', () => {
  it('has the size that was chosen, upright or sideways', () => {
    const letter = { ...SAME_PAGE, size: 'letter' } as const;
    expect(paperOf(letter, false, 2)).toMatchObject({ width: 612, height: 792, margin: 0 });
    expect(paperOf(letter, true, 2)).toMatchObject({ width: 792, height: 612 });
    const a4 = paperOf({ ...letter, size: 'a4' }, false, 2)!;
    expect([a4.width, a4.height].map((side) => side.toFixed(2))).toEqual(['595.28', '841.89']);
  });

  it('may be any size from an inch to 200, in inches or millimeters', () => {
    expect(custom('4', '6.5'), 'as typed, whatever way it lies').toMatchObject({
      width: 288,
      height: 468,
    });
    expect(custom('25', '5080', 'mm')).not.toBeNull();
    expect(custom('4,5', '1')).toMatchObject({ width: 324, height: 72 });
    for (const wrong of ['', '0', '0.9', '201', '-3', '1e2', 'x']) {
      expect(custom(wrong, '6'), wrong).toBeNull();
    }
  });

  it('keeps half of a very small page free of margins', () => {
    const choice = { ...SAME_PAGE, size: 'custom', width: '1', height: '1' } as const;
    expect(paperOf({ ...choice, margin: 'normal' }, false, 2)?.margin).toBe(18);
  });

  it('says its size in both units, and changes one into the other', () => {
    expect(pageWords({ width: 612, height: 792 })).toBe('8.5 × 11 in (216 × 279 mm)');
    expect(inUnit('8.5', 'in', 'mm')).toBe('216');
    expect(inUnit('210', 'mm', 'in')).toBe('8.27');
    expect(inUnit('nonsense', 'mm', 'in')).toBe('nonsense');
  });
});

describe('the page chosen last', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const stub = (stored: string | null) => {
    let kept = stored;
    const localStorage = {
      getItem: () => kept,
      setItem: (_: string, value: string) => {
        kept = value;
      },
    };
    vi.stubGlobal('window', { localStorage });
  };

  it('comes back', () => {
    stub(null);
    expect(lastPage()).toEqual(SAME_PAGE);
    const choice = { ...SAME_PAGE, size: 'a5', margin: 'small', fits: false } as const;
    rememberPage(choice);
    expect(lastPage()).toEqual(choice);
  });

  it('is not trusted', () => {
    for (const bad of ['{', 'null', '[]', '{"size":"__proto__","unit":7,"width":{}}']) {
      stub(bad);
      expect(lastPage(), bad).toEqual(SAME_PAGE);
    }
  });
});
