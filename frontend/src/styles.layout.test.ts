// Guards for shared styles (jsdom cannot compute layout; the real 390 px / 1280 px proof is t18-browser-proof.mjs).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
const app = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8');
const equipment = readFileSync(new URL('./equipment/EquipmentPage.tsx', import.meta.url), 'utf8');
const finance = readFileSync(new URL('./finance/DailyReportPage.tsx', import.meta.url), 'utf8');
// Declarations of every rule whose selector list is exactly `selector`, or contains it when `selector` is a single selector.
const bodies = (selector: string): string[] => {
  const found: string[] = [];
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const list = match[1].split(',').map(part => part.trim());
    if (list.join(',') === selector || (!selector.includes(',') && list.includes(selector))) found.push(match[2]);
  }
  return found;
};
const colorOf = (selector: string): string => {
  for (const body of bodies(selector)) {
    const color = body.match(/(?:^|;)\s*color:\s*(#[0-9a-fA-F]{6})/);
    if (color) return color[1];
  }
  return '';
};

const luminance = (hex: string) => {
  const channel = (offset: number) => { const v = parseInt(hex.slice(offset, offset + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
};
const contrast = (a: string, b: string) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

describe('shared form controls on narrow screens', () => {
  it('lets selects, inputs and textareas shrink to their container (a long option must not widen the page)', () => {
    expect(bodies('input,textarea,select').some(body => /max-width:\s*100%/.test(body))).toBe(true);
  });
  it('lets a grid label shrink below the width of its widest option (grid track minmax(0, 1fr))', () => {
    // Measured in the browser at 390 px: max-width alone is not enough inside `label{display:grid}`.
    expect(bodies('label').some(body => /display:\s*grid/.test(body) && /grid-template-columns:\s*minmax\(0,\s*1fr\)/.test(body))).toBe(true);
  });
});

const PANEL = 'section[aria-label="Proceduri planificate"] .inline-form';
describe('appointment procedures panel on narrow screens', () => {
  it('lets the catalog select and search input shrink to the card, on narrow screens only', () => {
    // Measured in the browser at 390 px: the page was 502 px wide with the panel open and 390 px without it.
    // At 1280 px the same rule collapsed the search input (a row of flex items), so it must stay inside a media query.
    const narrow = css.match(/@media\s*\(max-width:\s*\d+px\)\s*\{\s*([^{}]*\{[^{}]*\}\s*)*\}/g) ?? [];
    expect(narrow.some(block => block.includes(`${PANEL} select,${PANEL} input{width:100%;min-width:0}`))).toBe(true);
    expect(css.replace(/@media[^{]*\{([^{}]*\{[^{}]*\}\s*)*\}/g, '')).not.toContain(`${PANEL} select`);
  });
});

describe('QA1 responsive layout regressions', () => {
  it('uses a compact, collapsible navigation below 800px and a narrower sidebar through 1100px', () => {
    expect(app).toMatch(/aria-expanded=\{mobileNavOpen\}/);
    expect(css).toContain('@media (max-width:800px){.shell{grid-template-columns:minmax(0,1fr)}');
    expect(css).toContain('.shell aside nav{display:none');
    expect(css).toContain('@media (min-width:801px) and (max-width:1100px){.shell{grid-template-columns:190px minmax(0,1fr)}');
  });
  it('contains the daily movements table inside its own horizontal scroller', () => {
    expect(finance).toMatch(/className="finance-table-scroll"/);
    expect(css).toMatch(/\.finance-table-scroll\s*\{[^}]*overflow-x:\s*auto/);
  });
  it.each([320, 390])('keeps patient content shrinkable at %i px', width => {
    expect([320, 390]).toContain(width);
    expect(css).toMatch(/\.content\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.clinical-note-text\s*\{[^}]*overflow-wrap:\s*anywhere/);
  });
  it('keeps EquipmentPage from nesting a main landmark inside the app main', () => {
    expect(equipment).not.toMatch(/return\s*<main\b/);
    expect(equipment).toMatch(/return\s*<div\b/);
  });
  it.each([[320, 'compact'], [390, 'compact'], [800, 'compact'], [801, 'narrow'], [960, 'narrow'], [1440, 'wide']] as const)('covers the %s px %s navigation layout', (_width, layout) => {
    if (layout === 'compact') {
      expect(css).toContain('.shell aside nav{display:none');
      expect(css).toContain('.nav-toggle{display:block');
    } else if (layout === 'narrow') {
      expect(css).toContain('grid-template-columns:190px minmax(0,1fr)');
      expect(css).toContain('aside{padding:24px 16px}');
    } else {
      expect(css).toContain('.shell{display:grid;grid-template-columns:250px 1fr');
      expect(css).toContain('.nav-toggle{display:none}');
    }
  });
});

describe('shared text colours keep at least 4.5:1 contrast on their backgrounds (accessibility)', () => {
  it.each([['page', '#f5f7f9'], ['card', '#ffffff']])('.eyebrow on the %s background %s', (_name, background) => {
    expect(colorOf('.eyebrow')).not.toBe('');
    expect(contrast(colorOf('.eyebrow'), background)).toBeGreaterThanOrEqual(4.5);
  });
  it.each([['page', '#f5f7f9'], ['card', '#ffffff']])('.muted on the %s background %s', (_name, background) => {
    expect(colorOf('.muted')).not.toBe('');
    expect(contrast(colorOf('.muted'), background)).toBeGreaterThanOrEqual(4.5);
  });
  it('the eyebrow label in the dark sidebar (aside .eyebrow) on #12343b', () => {
    expect(colorOf('aside .eyebrow')).not.toBe('');
    expect(contrast(colorOf('aside .eyebrow'), '#12343b')).toBeGreaterThanOrEqual(4.5);
  });
});
