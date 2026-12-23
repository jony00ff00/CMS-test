// Sample content, used by the app's "Load example" and by scripts/make-fixtures.ts (the test files).
// Plain TypeScript with no dependencies, so both can import it.

/** A 2x2 red PNG, small enough to inline. */
export const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAwMDAwMDAAAAMAAH0nkv8AAAAAElFTkSuQmCC';

export const SAMPLE_CONTENT = {
  title: 'Field Guide to Node Gardens',
  intro: 'Node gardens grow best in well-structured documents.',
  sections: [
    { heading: 'Getting started', body: 'Plant a source node first. Then connect a selector to it.' },
    { heading: 'Pricing', body: 'The basic plan costs nothing. The pro plan adds snippets.' },
  ],
  quote: 'Every node does one job well.',
  steps: ['Upload a document', 'Select some text', 'Apply a snippet'],
  table: [
    ['Node', 'Input', 'Output'],
    ['Source', 'File', 'Document'],
    ['Selector', 'Document', 'Selection'],
  ],
};

export function sampleHtml(): string {
  const content = SAMPLE_CONTENT;
  const sections = content.sections.map((s) => `  <h2>${s.heading}</h2>\n  <p>${s.body}</p>`).join('\n');
  const steps = content.steps.map((s) => `    <li>${s}</li>`).join('\n');
  const [head, ...rows] = content.table;
  const tr = (cells: string[], tag: string) => `      <tr>${cells.map((c) => `<${tag}>${c}</${tag}>`).join('')}</tr>`;
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${content.title}</title></head>
<body>
  <h1>${content.title}</h1>
  <p>${content.intro.replace('well-structured', '<strong>well-structured</strong>').replace('grow best', '<em>grow best</em>')}</p>
${sections}
  <blockquote><p>${content.quote}</p></blockquote>
  <p><img src="data:image/png;base64,${PNG_BASE64}" alt="Logo"></p>
  <ol>
${steps}
  </ol>
  <table>
    <thead>
${tr(head, 'th')}
    </thead>
    <tbody>
${rows.map((r) => tr(r, 'td')).join('\n')}
    </tbody>
  </table>
</body>
</html>
`;
}

export function sampleJson(): string {
  const content = SAMPLE_CONTENT;
  return (
    JSON.stringify(
      {
        title: content.title,
        summary: `${content.intro}\n\nEach node does one job.`,
        articles: content.sections.map((s) => ({ title: s.heading, body: `<p>${s.body}</p>` })),
        faq: [
          { q: 'Can I use JSON?', a: 'Yes. Map **string fields** with JSONPath.' },
          { q: 'Is the source changed?', a: 'No. Nodes never change their inputs.\n\n- Sources stay intact\n- Output is new' },
        ],
        meta: { id: 'guide-001', tags: ['nodes', 'cms'] },
      },
      null,
      2,
    ) + '\n'
  );
}

/**
 * A sample slide deck (written as tests/fixtures/sample.pptx). 12 text slides, so slide 10 must sort after slide 2,
 * then a table, a picture and a chart (`extras`, slides 13–15).
 */
export const SAMPLE_DECK = {
  title: SAMPLE_CONTENT.title,
  subtitle: 'A short tour in slides',
  slides: [
    ...SAMPLE_CONTENT.sections.map((s) => ({ title: s.heading, bullets: s.body.split('. ').map((b) => b.replace(/\.$/, '')), notes: `Talk about ${s.heading.toLowerCase()}.` })),
    { title: 'How it works', bullets: ['Sources', ['HTML, Word and JSON', ['And now PowerPoint']], 'Selectors'], notes: '' },
    { title: 'Steps', numbered: SAMPLE_CONTENT.steps, notes: 'Go through the steps slowly.' },
    { title: 'Hidden extra', bullets: ['Only for the long version'], notes: '', hidden: true },
    ...Array.from({ length: 5 }, (_, i) => ({ title: `Topic ${i + 1}`, bullets: [`Point ${i + 1}`], notes: '' })),
    { title: 'Thanks', bullets: [], notes: 'Questions?', link: { text: 'Read the docs', url: 'https://example.com/docs' } },
  ],
  extras: {
    table: { title: 'Nodes', rows: SAMPLE_CONTENT.table, merged: 'Everything else' },
    picture: { title: 'Our logo', alt: 'Logo', link: 'https://example.com/' },
    chart: { title: 'Growth', name: 'Gardens', categories: ['2024', '2025', '2026'], values: [3, 7, 12] },
  },
};

/** A second document for the "Two documents" example: a section of it is copied into the guide. */
export function sampleNotesHtml(): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Gardener's notes</title>
<style>.tip { color: #166534; font-weight: 600; }</style></head>
<body>
  <h1>Gardener's notes</h1>
  <p>Notes from the greenhouse.</p>
  <h2>Watering</h2>
  <p class="tip">Water a new node once, then let it settle.</p>
  <p>Old nodes need less water than new ones.</p>
  <h3>In winter</h3>
  <p>Water every other week.</p>
  <h2>Pests</h2>
  <p>Loops are the worst pest: the canvas refuses them.</p>
</body>
</html>
`;
}

/** A deck for "Update from new version" tests: a slide list (title, bullets or a table). */
export interface UpdateDeckSlide {
  title: string;
  subtitle?: string;
  bullets?: string[];
  table?: string[][];
}

/** The original deck: a hand-made page (`updatePageHtml`) was made from it. */
/** The slide template fixture (PowerPoint L6): its colours and the example slide a new deck leaves out. */
/**
 * The media deck (fixture `media.pptx`, PowerPoint L7): a video and a sound (a tiny H.264 clip and a WAV beep), a line
 * chart, a pie chart and SmartArt with its saved drawing.
 */
export const MEDIA_DECK = {
  videoTitle: 'A short film',
  audioTitle: 'A sound',
  lineTitle: 'Visitors',
  pieTitle: 'Where the harvest went',
  smartArtTitle: 'How it grows',
  smartArt: ['Seed', 'Sprout', 'Flower'],
  smartArtColor: '2E8B57',
  mp4: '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',
  wav: 'UklGRoYGAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgATElTVBoAAABJTkZPSVNGVA4AAABMYXZmNjAuMTYuMTAwAGRhdGFABgAAgYWKjY+PjoqFgHt2cnBwcXV5foSJjY+PjouGgXx3c3BwcXR4fYOIjI+PjoyHgn13c3BwcHN3fYKHjI6Pj4yIg314dHFwcHN3fIGGi46Pj42JhH55dXFwcHJ2e4CFio6Pj42KhYB6dXJwcHF1en+EiY2Pj46KhoF7dnJwcHF0eX6DiIyPj46Lh4J8d3NwcHFzeH2DiIyPkI+MiIN9eHRxcHBzd3yCh4uOj4+MiIN+eXRxcHBydnuBhoqOj4+NiYR/enVxcHBydXp/hYqNj4+OioWAe3ZycHBxdXl+hImNj4+Oi4aBfHdzcHBxdHh9g4iMj4+OjIeCfXdzcHBwc3d8goeMjo+PjIiDfXh0cXBwc3d8gYaLjo+PjYmEfnl1cXBwcnZ7gIWKjo+PjYqFgHp1cnBwcXV6f4SJjY+PjoqGgXt2cnBwcXR5foOIjI+PjouHgnx3c3BwcXR4fYKIjI+Pj4yIgn14dHFwcHN3fIKHi46Pj4yIg355dHFwcHJ2e4GGio6Pj42JhH96dXFwcHJ1en+Fio2Pj46KhYB7dnJwcHF1eX6EiY2Pj46LhoF8d3NwcHF0eH2DiIyPj46Mh4J9d3NwcHBzd32Ch4yOj4+MiIN9eHRxcHBzd3yBhouOj4+NiYR+eXVxcHBydnuAhYqOj4+NioWAenVycHBxdXp/hImNj4+OioaBe3ZycHBxdHl+g4iMj4+Oi4eCfHdzcHBxc3h9g4iMj5CPjIiDfXh0cXBwc3d8goeLjo+PjIiDfnl0cXBwcnZ7gYaKjo+PjYmEf3p1cXBwcnV6f4WKjY+PjoqFgHt2cnBwcXV5foSJjY+PjouGgXx3c3BwcXR4fYOIjI+PjoyHgn13c3BwcHN3fIKHjI6Pj4yIg314dHFwcHN3fIGGi46Pj42JhH55dXFwcHJ2e4CFio6Pj42KhYB6dXJwcHF1en+EiY2Pj46KhoF7dnJwcHF0eX6DiIyPj46Lh4J8d3NwcHF0eH2CiIyPj4+MiIN9eHRxcHBzd3yCh4uOj4+MiIN+eXRxcHBydnuBhoqOj4+NiYR/enVxcHBydXp/hYqNj4+OioWAe3ZycHBxdXl+hImNj4+Oi4aBfHdzcHBxdHh9g4iMj4+OjIeCfXdzcHBwc3d9goeMjo+PjIiDfXh0cXBwc3d8gYaLjo+PjYmEfnl1cXBwcnZ7gIWKjo+PjYqFgHp1cnBwcXV6f4SJjY+PjoqGgXt2cnBwcXR5foOIjI+PjouHgnx3c3BwcXN4fYOIjI+Qj4yIg314dHFwcHN3fIKHi46Pj4yIg355dHFwcHJ2e4GGio6Pj42JhH96dXFwcHJ1en+Fio2Pj46KhYB7dnJwcHF1eX6EiY2Pj46LhoF8d3NwcHF0eH2DiIyPj46Mh4J9d3NwcHBzd3yCh4yOj4+MiIN9eHRxcHBzd3yBhouOj4+NiYR+eXVxcHBydnuAhYqOj4+NioWAenVycHBxdXp/hImNj4+OioaBe3ZycHBxdHl+g4iMj4+Oi4eCfHdzcHBxdHh9goiMj4+PjIiDfXh0cXBwc3d8goeLjo+PjIiDfnl0cXBwcnZ7gYaKjo+PjYmEf3p1cXBwcnV6f4WKjY+PjoqFgHt2cnBwcXV5foSJjY+PjouGgXx3c3BwcXR4fYOIjI+PjoyHgn13c3BwcHN3fYKHjI6Pj4yIg314dHFwcHN3fIGGi46Pj42JhH55dXFwcHJ2e4CFio6Pj42KhYB6dXJwcHF1en+EiY2Pj46KhoF7dnJwcHF0eX6DiIyPj46Lh4J8d3NwcHFzeH2DiIyPkI+MiIN9eHRxcHBzd3yCh4uOj4+MiIN+eXRxcHBydnuBhoqOj4+NiYR/enVxcHBydXp/hYqNj4+OioWAe3ZycHBxdXl+hImNj4+Oi4aBfHdzcHBxdHh9g4iMj4+OjIeCfXdzcHBwc3d8goeMjo+PjIiDfXh0cXBwc3d8gYaLjo+PjYmEfnl1cXBwcnZ7gIWKjo+PjYqFgHp1cnBwcXV6f4SJjY+PjoqGgXt2cnBwcXR5foOIjI+PjouHgnx3c3BwcXR4fYKIjI+Pj4yIg314dHFwcHN3fIKHi46Pj4yIg355dHFwcHJ2e4GGio6Pj42JhH96dXFwcHJ1eg==',
};

export const TEMPLATE_DECK = { accent: '7A3E9D', background: 'FBF8F2', exampleSlide: 'An example slide of the template' };

/** A small valid PNG logo (a green circle with a yellow sun), for the designed deck. */
export const LOGO_PNG = 'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAABOklEQVR42u2Zyw3CMAyGG6t3NkEMgMQWTMCNebgxAVtUYgDEJiwAnJCqPmjs/I7dNrk2sb/fj8pNq6os2xXQBrfnw2dqz/PSBFcCYqC1xAQLaKQY8gIvtRs8gKdkgzzCc/yRR3iOX/IKH+s/aMDfj5vRZ/vbC9oTAQn/DxwhZEgEoVLNgZfsZ/UAN/pSGO65IS6ygkeJoJzONezAesBqkbR8UNGX2GtzLisDsxZgPTJIR4xSQkWAlQDpVIm2t+4SQmUhxQ5ZOkecr1ER7I4CtLv29r0fJ3gGiXuNgYpkKvyPt9Z4k2h8E2d9C41BouF7ApC3xpqrzVlGCXcCvJdRl49iNnmFX3YPeMvCGA9JDnmBjyohaxFT/glhxAqe1cS5RcT6E0FpXsFwA0U5nGjaXe+f+hQxc5l6s6wvYWCdqFqer7QAAAAASUVORK5CYII=';

/** A deck with a designed look (PowerPoint L3–L5 tests): a branded master, shapes, colours, a table, a picture. */
export const LOOK_DECK = {
  club: 'Garden Club',
  title: 'Spring planting plan',
  subtitle: 'What goes in the ground this year',
  beds: { title: 'Three beds', bullets: ['Tomatoes along the south wall', 'Beans on the trellis', 'Herbs by the kitchen door'], highlight: 'south wall' },
  callout: 'Water early',
  arrow: 'Next: compost',
  table: { title: 'Sowing dates', rows: [['Crop', 'Indoors', 'Outdoors'], ['Tomatoes', 'March', 'May'], ['Beans', 'April', 'May'], ['Basil', 'April', 'June']] },
  long: { title: 'Notes from the last meeting', text: 'We agreed to share tools, to start a seed swap in February, to keep a list of who waters on which days during the summer holidays, and to ask the council about a second water butt for the far beds. Everyone brings one plant to the spring fair. '.repeat(3).trim() },
};

export const UPDATE_DECK_ORIGINAL: UpdateDeckSlide[] = [
  { title: 'Garden club plan', subtitle: 'Spring meeting, March 2026' },
  { title: 'This year’s goals', bullets: ['Plant 40 new trees along the river', 'Double the number of volunteers', 'Open the seed library in May'] },
  { title: 'Budget', table: [['Item', 'Cost'], ['Trees', '€2,400'], ['Tools', '€800'], ['Seeds', '€300']] },
  { title: 'Volunteer days', bullets: ['First Saturday of every month', 'Meet at the north gate at 9:00', 'Bring gloves and water'] },
  { title: 'Last year', bullets: ['We planted 25 trees', 'Twelve volunteers joined'] },
  { title: 'Contact', bullets: ['Email the club at hello@example.com'] },
];

/**
 * The edited deck: changed words (a subtitle, a bullet, table cells, a paraphrased line in the page), a bullet
 * removed and one added, a slide removed ("Last year") and one added ("Workshops").
 */
export const UPDATE_DECK_UPDATED: UpdateDeckSlide[] = [
  { title: 'Garden club plan', subtitle: 'Spring meeting, April 2026' },
  { title: 'This year’s goals', bullets: ['Plant 60 new trees along the river', 'Double the number of volunteers', 'Start a compost project'] },
  { title: 'Budget', table: [['Item', 'Cost'], ['Trees', '€3,600'], ['Tools', '€800'], ['Seeds', '€350']] },
  { title: 'Volunteer days', bullets: ['Second Saturday of every month', 'Meet at the north gate at 9:30', 'Bring gloves and water'] },
  { title: 'Workshops', bullets: ['Pruning, 12 April', 'Composting, 3 May'] },
  { title: 'Contact', bullets: ['Email the club at hello@example.com'] },
];

/** A page someone made by hand from `UPDATE_DECK_ORIGINAL`: its own markup, extra text, a script, one line reworded. */
export function updatePageHtml(): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Garden club plan</title>
<style>
  body { font-family: Georgia, serif; max-width: 44rem; margin: 2rem auto; color: #1f2937; }
  .hero { border-bottom: 3px solid #166534; }
  .goals li::marker { color: #166534; font-weight: 700; }
  table { border-collapse: collapse; } td, th { border: 1px solid #d1d5db; padding: 4px 10px; }
</style></head>
<body>
  <nav><a href="#goals">Goals</a> · <a href="#budget">Budget</a> · <a href="#days">Volunteer days</a></nav>
  <header class="hero">
    <h1>Garden club <em>plan</em></h1>
    <p class="subtitle">Spring meeting, March 2026</p>
  </header>
  <p class="intro">Everything we agreed at the spring meeting, in one page.</p>
  <section id="goals">
    <h2>This year’s goals</h2>
    <ol class="goals">
      <li>Plant <strong>40</strong> new trees along the river</li>
      <li>Double the number of volunteers</li>
      <li>Open the seed library in May</li>
    </ol>
  </section>
  <section id="budget">
    <h2>Budget</h2>
    <table><thead><tr><th>Item</th><th>Cost</th></tr></thead>
    <tbody><tr><td>Trees</td><td>€2,400</td></tr><tr><td>Tools</td><td>€800</td></tr><tr><td>Seeds</td><td>€300</td></tr></tbody></table>
  </section>
  <section id="days">
    <h2>Volunteer days</h2>
    <p>First Saturday of every month</p>
    <p>We meet at the north gate at 9 am</p>
    <p>Bring gloves and water</p>
  </section>
  <section id="last-year" class="looking-back">
    <h2>Last year</h2>
    <p>We planted 25 trees</p>
    <p>Twelve volunteers joined</p>
  </section>
  <footer>
    <p>Email the club at <a href="mailto:hello@example.com">hello@example.com</a></p>
    <p class="small">© <span id="year"></span> Garden club</p>
  </footer>
  <script>document.getElementById('year').textContent = String(new Date().getFullYear());</script>
</body>
</html>
`;
}
