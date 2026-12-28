import { describe, expect, it } from 'vitest';
import type { Element, Text } from 'hast';
import { parseHtml, serialize, updateFromVersion, type CmsDocument } from '../../src/engine';
import { encodeForLiteral, stringsIn } from '../../src/engine/update/code-text';

/** A deck as the .pptx importer makes it: one section per slide, a title, then paragraphs. */
const deck = (slides: string[][]) =>
  parseHtml(slides.map((s, i) => `<section class="slide" data-slide="${i + 1}"><h2>${s[0]}</h2>${s.slice(1).map((p) => `<p>${p}</p>`).join('')}</section>`).join(''));

const owner = { kind: 'asset' as const, index: 0 };
const texts = (src: string) => stringsIn(src, owner).map((p) => p.text);

/** The page's script source (its first <script>). */
const scriptOf = (doc: CmsDocument) => {
  const find = (nodes: CmsDocument['tree']['children']): Element | undefined => {
    for (const n of nodes) {
      if (n.type !== 'element') continue;
      if (n.tagName === 'script') return n;
      const inner = find(n.children);
      if (inner) return inner;
    }
  };
  return (find(doc.tree.children)!.children[0] as Text).value;
};

/** Run a script's source as the page would, and return the strings it builds. */
const run = (src: string) => new Function(`${src}; return { STEPS, LABELS };`)() as { STEPS: string[][]; LABELS: string[] };

const SCRIPT = `
  // Steps: 'not this'
  const STEPS = [
    ['Mine pumps waste brine down 38 wells', 'The wells were meant to return spent brine.'],
    ["Tap water turns salty", "Dunlow’s supply was declared unfit."],
  ];
  /* a comment with "quotes" */
  const LABELS = ['Soil', 'Sellin Aquifer', 'Deep rock'];
  const re = /'[a-z]+"/g, half = 10 / 2, other = 4 / 2;
  const html = STEPS.map(([t, d], i) => \`<li><span class="num">\${i + 1}</span><b>\${t}</b> Read more about step \${i + 1}</li>\`);
  document.querySelector('#steps').innerHTML = html.join('');
`;
const PAGE = `<h1>How mining brine reached the water</h1><p>Waste escaped through corroded wells.</p><ol id="steps"></ol><script>${SCRIPT}</script>
  <footer><span>Source: The Ledger, 23 December 2026. Not to scale.</span><span>Fictional sample</span></footer>`;
const ORIGINAL = [
  'How mining brine reached the water',
  'Waste escaped through corroded wells.',
  'Mine pumps waste brine down 38 wells',
  'Tap water turns salty',
  'Soil',
  'Sellin Aquifer',
  'Deep rock',
  'Source: The Ledger, 23 December 2026. Not to scale.',
];

describe('text in the page’s scripts (strings)', () => {
  it('reads string literals, escapes and template parts, and skips comments, regexes and code', () => {
    const found = texts(SCRIPT);
    expect(found).toEqual(
      expect.arrayContaining([
        'Mine pumps waste brine down 38 wells',
        'The wells were meant to return spent brine.',
        'Tap water turns salty',
        'Dunlow’s supply was declared unfit.',
        'Soil',
        'Sellin Aquifer',
        'Deep rock',
        'Read more about step',
      ]),
    );
    expect(found).not.toContain('not this');
    expect(found.join(' ')).not.toMatch(/quotes|\[a-z\]|#steps|<li>|num/);
    expect(texts(`const a = 'It\\'s here', b = "Line\\nnext", c = '\\u00e9t\\u00e9 \\x41';`)).toEqual(['It’s here'.replace('’', "'"), 'Line\nnext', 'été A']);
    // Nested templates and braces inside ${…}.
    expect(texts('const t = `Before ${cond ? `inner text` : {a: 1}.a} after text`;')).toEqual(['Before', 'inner text', 'after text']);
  });

  it('maps each character back to the source, escapes included', () => {
    const src = `x = 'It\\'s salty';`;
    const [p] = stringsIn(src, owner);
    expect(p.text).toBe("It's salty");
    expect(src.slice(p.starts[0], p.ends[p.ends.length - 1])).toBe("It\\'s salty");
  });

  it('writes new text escaped for its quote and as HTML between tags', () => {
    expect(encodeForLiteral("Dunlow's tap", "'", false)).toBe("Dunlow\\'s tap");
    expect(encodeForLiteral('Say "no"\nnow', '"', false)).toBe('Say \\"no\\"\\nnow');
    expect(encodeForLiteral('Cost ${x} `y`', '`', false)).toBe('Cost \\${x} \\`y\\`');
    expect(encodeForLiteral('Salt & <b>', '`', true)).toBe('Salt &amp; &lt;b&gt;');
  });

  it('finds text a script writes and changes it in the script, so the page shows the new text when it runs', () => {
    const page = parseHtml(PAGE, { keepCode: true });
    const updated = [...ORIGINAL];
    updated[3] = "Tap water turns brackish: it's unfit";
    updated[6] = 'Bedrock';
    const r = updateFromVersion(page, deck([ORIGINAL]), deck([updated]));
    expect(r.found).toBe(ORIGINAL.length);
    expect(r.foundInCode).toBe(5);
    expect(r.warnings).toEqual([]);
    const byOld = Object.fromEntries(r.changes.map((c) => [c.old, c]));
    expect(byOld['Tap water turns salty']).toMatchObject({ status: 'applied', inCode: true, message: 'Changed in the page’s code (a script writes it)' });
    expect(byOld['Deep rock']).toMatchObject({ status: 'applied', inCode: true });
    const src = scriptOf(r.document);
    expect(src).toContain(`["Tap water turns brackish: it's unfit", "Dunlow’s supply was declared unfit."]`);
    expect(src).toContain(`'Bedrock'`);
    const { STEPS, LABELS } = run(src.replace(/document\.querySelector[^\n]*/, ''));
    expect(STEPS[1][0]).toBe("Tap water turns brackish: it's unfit");
    expect(LABELS).toEqual(['Soil', 'Sellin Aquifer', 'Bedrock']);
    // The page given is not changed.
    expect(scriptOf(page)).toContain("'Deep rock'");
  });

  it('changes part of a longer string, and escapes a quote that closes it', () => {
    const page = parseHtml(`<p>Intro text here.</p><script>const s = 'Prefix words. Dunlow tap water. More words';</script>`, { keepCode: true });
    const r = updateFromVersion(page, deck([['Intro text here.', 'Dunlow tap water.']]), deck([['Intro text here.', "Dunlow's tap water."]]));
    expect(r.changes[0]).toMatchObject({ status: 'applied', inCode: true });
    expect(scriptOf(r.document)).toBe("const s = 'Prefix words. Dunlow\\'s tap water. More words';");
  });

  it('asks before removing text from a script, and empties it when applied', () => {
    const page = parseHtml(PAGE, { keepCode: true });
    const updated = ORIGINAL.filter((t) => t !== 'Sellin Aquifer');
    const r = updateFromVersion(page, deck([ORIGINAL]), deck([updated]));
    const change = r.changes.find((c) => c.old === 'Sellin Aquifer')!;
    expect(change).toMatchObject({ status: 'conflict', inCode: true });
    expect(r.problems.length).toBe(1);
    expect(scriptOf(r.document)).toContain("'Sellin Aquifer'");
    const again = updateFromVersion(page, deck([ORIGINAL]), deck([updated]), { decisions: { [change.key]: { action: 'apply' } } });
    expect(again.changes.find((c) => c.old === 'Sellin Aquifer')).toMatchObject({ status: 'applied', message: 'Emptied in the page’s code (a script writes it)' });
    expect(scriptOf(again.document)).toContain(`['Soil', '', 'Deep rock']`);
  });

  it('says where new text next to script text belongs', () => {
    const page = parseHtml(PAGE, { keepCode: true });
    const updated = [...ORIGINAL.slice(0, 5), 'Clay', ...ORIGINAL.slice(5)];
    const r = updateFromVersion(page, deck([ORIGINAL]), deck([updated]));
    expect(r.changes.find((c) => c.new === 'Clay')).toMatchObject({ status: 'not-placed', message: 'New text next to text in the page’s code (a script writes it): add it there by hand' });
  });

  it('changes a head script kept as the page’s snippet asset', () => {
    const page = parseHtml(`<html><head><script>window.LABEL = 'Failing orchards';</script></head><body><p>Intro text here.</p></body></html>`, { keepCode: true });
    const r = updateFromVersion(page, deck([['Intro text here.', 'Failing orchards']]), deck([['Intro text here.', 'Dying orchards']]));
    expect(r.changes[0]).toMatchObject({ status: 'applied', inCode: true });
    expect(r.document.meta.snippetAssets!.find((a) => a.key.startsWith('page-'))!.js).toContain("'Dying orchards'");
    expect(page.meta.snippetAssets!.find((a) => a.key.startsWith('page-'))!.js).toContain("'Failing orchards'");
  });

  it('only reads scripts the page kept, and never inside a selected part of the page', () => {
    const updated = [...ORIGINAL];
    updated[4] = 'Topsoil';
    const dropped = updateFromVersion(parseHtml(PAGE), deck([ORIGINAL]), deck([updated]));
    expect(dropped.changes[0]).toMatchObject({ status: 'not-found' });
    const scoped = updateFromVersion(parseHtml(PAGE, { keepCode: true }), deck([ORIGINAL]), deck([updated]), { scope: [{ start: 0, end: 10 }] });
    expect(scoped.changes[0].inCode).toBeUndefined();
  });

  it('leaves numbers alone: a script usually counts them', () => {
    const page = parseHtml(`<p>Intro text here.</p><script>const n = ['1', '2']; const label = 'First step';</script>`, { keepCode: true });
    const r = updateFromVersion(page, deck([['Intro text here.', '1', 'First step']]), deck([['Intro text here.', '7', 'First stage']]));
    expect(r.changes.find((c) => c.old === '1')!.inCode).toBeUndefined();
    expect(scriptOf(r.document)).toContain(`['1', '2']`);
    expect(r.changes.find((c) => c.old === 'First step')).toMatchObject({ status: 'applied', inCode: true });
  });
});

describe('short text inside longer text (a year in a footer)', () => {
  it('does not hold the longer text against the line it belongs to', () => {
    // The footer runs straight into the next span; slide 2 has a lone "2026" that is also in the footer.
    const page = parseHtml(
      `<h1>Title of the graphic</h1><p>11 of 38</p><p>wells were cased with weak steel</p>` +
        `<footer><span>Source: The Ledger, 23 December 2026. Not to scale.</span><span>Fictional sample</span></footer>`,
    );
    const original = [
      ['Title of the graphic', 'Source: The Ledger, 23 December 2026. Not to scale.', '11 of 38', 'wells were cased with weak steel'],
      ['Timeline', '2025', '2026'],
    ];
    const updated = [['Title of the graphic', 'Source: The Ledger, 24 December 2026. Not to scale.', '11 of 38', 'wells were cased with weak steel'], original[1]];
    const r = updateFromVersion(page, deck(original), deck(updated));
    expect(r.changes[0]).toMatchObject({ status: 'applied', how: 'moved' });
    expect(serialize(r.document)).toContain('24 December 2026. Not to scale.');
  });
});
