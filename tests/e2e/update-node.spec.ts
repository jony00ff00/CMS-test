import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { storeFile } from '../../src/engine';
import { seedLibrary } from '../../src/snippets/seed';
import { toProjectFile } from '../../src/store/project';

const node = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);
const inspector = (page: Page) => page.getByRole('complementary', { name: 'Inspector' });
const preview = (page: Page) => page.frameLocator('iframe[title="Output preview"]');
const fixture = (name: string) => readFileSync(join(import.meta.dirname, '..', 'fixtures', name));

/** A page made by hand from a deck, the deck and its edited version, into "Update from new version", then an Output. */
function project(options: { selector?: boolean } = {}) {
  const pageFile = storeFile('update-page.html', fixture('update-page.html').toString(), 'page-file');
  const original = storeFile('update-original.pptx', new Uint8Array(fixture('update-original.pptx')), 'original-file');
  const updated = storeFile('update-updated.pptx', new Uint8Array(fixture('update-updated.pptx')), 'updated-file');
  const graph = {
    nodes: [
      { id: 'page', type: 'documentSource', name: 'Page', config: { fileId: pageFile.id, html: { keepCode: true } }, position: { x: 0, y: 0 } },
      { id: 'original', type: 'documentSource', name: 'Original deck', config: { fileId: original.id }, position: { x: 0, y: 200 } },
      { id: 'updated', type: 'documentSource', name: 'New deck', config: { fileId: updated.id }, position: { x: 0, y: 400 } },
      { id: 'update', type: 'update', config: {}, position: { x: 340, y: 180 } },
      { id: 'out', type: 'output', config: { format: 'html', fullDocument: true, inlineAssets: true }, position: { x: 680, y: 180 } },
    ],
    edges: [
      { id: 'e1', source: 'page', sourcePort: 'document', target: 'update', targetPort: 'page' },
      { id: 'e2', source: 'original', sourcePort: 'document', target: 'update', targetPort: 'original' },
      { id: 'e3', source: 'updated', sourcePort: 'document', target: 'update', targetPort: 'updated' },
      { id: 'e4', source: 'update', sourcePort: 'document', target: 'out', targetPort: 'document' },
    ],
  };
  if (options.selector) {
    // A Selector picks the goals section of the page; the page itself is not connected to the update.
    graph.nodes.push({ id: 'goals', type: 'selector', name: 'Goals only', config: { mode: 'css', selector: '#goals' }, position: { x: 170, y: -160 } } as never);
    graph.edges = graph.edges.filter((e) => e.id !== 'e1');
    graph.edges.push({ id: 'e5', source: 'page', sourcePort: 'document', target: 'goals', targetPort: 'document' });
  }
  const file = toProjectFile({ graph, files: { [pageFile.id]: pageFile, [original.id]: original, [updated.id]: updated }, library: seedLibrary() });
  return { name: 'update.node-cms.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) };
}

/** Click in the preview right after `phrase` (puts the cursor there, like a mouse click). */
async function clickAfter(page: Page, phrase: string) {
  await expect(preview(page).locator('body')).toContainText(phrase);
  const frame = (await (await page.locator('iframe[title="Output preview"]').elementHandle())!.contentFrame())!;
  await frame.evaluate((p) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = (n as Text).data.indexOf(p);
      if (i === -1) continue;
      const range = document.createRange();
      range.setStart(n, i + p.length);
      range.collapse(true);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
      const box = range.getBoundingClientRect();
      document.dispatchEvent(new PointerEvent('pointerup', { clientX: box.x, clientY: box.y, bubbles: true }));
      return;
    }
  }, phrase);
}

test('Update from new version: changes made in a hand-made page, new text copied in, the rest listed', async ({ page }) => {
  page.on('pageerror', (err) => {
    throw err;
  });
  await page.goto('/');
  await page.getByLabel('Project file').setInputFiles(project());
  await expect(node(page, 'update')).toContainText('13 of 14 changes made');
  await expect(node(page, 'update')).toContainText('1 problem');
  await expect(node(page, 'out')).toContainText('1 problem before this page');

  // The page: the deck's changes made, new text in copies of the page's own elements, its markup and script kept.
  await node(page, 'out').click();
  await expect(preview(page).locator('.subtitle')).toHaveText('Spring meeting, April 2026');
  await expect(preview(page).locator('.goals strong')).toHaveText('60');
  await expect(preview(page).locator('.goals li', { hasText: 'Start a compost project' })).toHaveCount(1);
  await expect(preview(page).locator('h2', { hasText: 'Workshops' })).toHaveCount(1);
  await expect(preview(page).locator('#last-year')).toHaveCount(0);
  await expect(preview(page).locator('#year')).toHaveText(String(new Date().getFullYear()));

  // The node's list of changes, what changed and what it recognised in the page.
  await node(page, 'update').click();
  const changes = inspector(page).getByRole('region', { name: 'Changes' });
  await expect(changes).toContainText('14 differences: 13 made in the page, 1 needs you.');
  await expect(changes.locator('.update-change.status-conflict')).toContainText('Meet at the north gate at 9:0030');
  const show = page.getByRole('group', { name: 'Show' });
  await show.getByRole('button', { name: 'Changes' }).click();
  await expect(preview(page).locator('[data-cms-match]', { hasText: 'Start a compost project' })).toHaveCount(1);
  await show.getByRole('button', { name: 'Recognised' }).click();
  await expect.poll(() => preview(page).locator('[data-cms-match]').count()).toBeGreaterThan(20);
  await page.screenshot({ path: 'test-results/update-node.png' });

  // Skipping the reworded line clears its problem.
  await changes.locator('.update-change.status-conflict').getByRole('button', { name: 'Skip' }).click();
  await expect(node(page, 'update')).not.toContainText('problem');
  await expect(changes.locator('.update-change.status-skipped')).toContainText('Left as it is (skipped)');
  await changes.locator('.update-change.status-skipped').getByRole('button', { name: 'Undo skip' }).click();
  await expect(node(page, 'update')).toContainText('1 problem');

  // Moving the new goal: Move, then a click in the preview.
  const compost = changes.locator('.update-change', { hasText: 'Start a compost project' });
  await compost.getByRole('button', { name: 'Move' }).click();
  await clickAfter(page, 'Bring gloves and water');
  await page.getByRole('dialog', { name: 'Point here' }).getByRole('button', { name: 'After this paragraph' }).click();
  await expect(compost).toContainText('Added where you picked (after a p)');
  await show.getByRole('button', { name: 'Result' }).click();
  await expect(preview(page).locator('p', { hasText: 'Start a compost project' })).toHaveCount(1);
  await expect(preview(page).locator('li', { hasText: 'Start a compost project' })).toHaveCount(0);
  await compost.getByRole('button', { name: 'Undo place' }).click();
  await expect(preview(page).locator('li', { hasText: 'Start a compost project' })).toHaveCount(1);
});

test('"Update a page" in the Simple view: the changes listed, one skipped, then the new baseline', async ({ page }) => {
  page.on('pageerror', (err) => {
    if (!err.stack?.includes('about:srcdoc')) throw err;
  });
  await page.goto('/');
  await page.getByRole('group', { name: 'Editor' }).getByRole('button', { name: 'Simple' }).click();
  await page.getByRole('button', { name: 'Update a page' }).click();
  await expect(page.getByRole('tablist', { name: 'Pages' })).toBeVisible({ timeout: 30_000 });

  const docs = page.getByRole('region', { name: 'Documents' });
  await expect(docs.getByRole('listitem')).toHaveCount(3);
  await expect(docs).toContainText('Page (made by hand)');
  await expect(docs).toContainText('Original version (PowerPoint)');

  const changes = page.getByRole('region', { name: 'Changes from the new version' });
  await expect(changes).toContainText('need');
  const baseline = changes.getByRole('button', { name: 'Make this the new baseline' });
  await expect(baseline).toBeDisabled();
  await page.screenshot({ path: 'test-results/update-simple-view.png' });

  // Deal with the change that needs you, then make the result the page.
  const conflict = changes.locator('.update-change.status-conflict');
  await conflict.getByRole('button', { name: 'Skip' }).click();
  await expect(baseline).toBeEnabled();
  await baseline.click();
  await expect(changes).toContainText('The two versions have the same text.');
  await expect(page.frameLocator('iframe[title^="Page preview"]').locator('h2', { hasText: 'Workshops' })).toHaveCount(1);
});

/** Drag from an output handle to an input handle. */
async function connect(page: Page, from: string, fromPort: string, to: string, toPort: string) {
  const a = await node(page, from).locator(`.react-flow__handle.source[data-handleid="${fromPort}"]`).boundingBox();
  const b = await node(page, to).locator(`.react-flow__handle.target[data-handleid="${toPort}"]`).boundingBox();
  if (!a || !b) throw new Error('handle not visible');
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  await page.mouse.up();
}

test('Update from new version takes a Selector at Page: only the selected part of the page changes', async ({ page }) => {
  page.on('pageerror', (err) => {
    throw err;
  });
  await page.goto('/');
  await page.getByLabel('Project file').setInputFiles(project({ selector: true }));
  await expect(node(page, 'update')).toContainText('Connect a page and two versions');
  await page.locator('.react-flow__controls-fitview').click();
  await page.waitForTimeout(400);
  // A Selector's selection goes into Page.
  await connect(page, 'goals', 'selection', 'update', 'page');
  await expect(node(page, 'update')).toContainText('in 1 selected part');
  await expect(node(page, 'update')).not.toContainText('problem');

  await node(page, 'out').click();
  // Inside the goals section: the deck's changes.
  await expect(preview(page).locator('.goals strong')).toHaveText('60');
  await expect(preview(page).locator('.goals li', { hasText: 'Start a compost project' })).toHaveCount(1);
  // Outside it: as it was.
  await expect(preview(page).locator('.subtitle')).toHaveText('Spring meeting, March 2026');
  await expect(preview(page).locator('#last-year')).toHaveCount(1);
  await expect(preview(page).locator('h2', { hasText: 'Workshops' })).toHaveCount(0);

  await node(page, 'update').click();
  await expect(inspector(page).getByRole('region', { name: 'Changes' })).toContainText('Outside the selected part of the page');
  await page.screenshot({ path: 'test-results/update-selector-page.png' });
});

test('Update from new version: text a page’s script writes is changed in the script', async ({ page }) => {
  page.on('pageerror', (err) => {
    throw err;
  });
  const pageHtml = `<h1>How brine reached the water</h1><p>Waste escaped through corroded wells.</p><ol id="steps"></ol>
    <script>const STEPS = ['Mine pumps brine down 38 wells', 'Tap water turns salty'];
    document.getElementById('steps').innerHTML = STEPS.map((s) => \`<li>\${s}</li>\`).join('');</script>`;
  const version = (step: string) =>
    `<section class="slide" data-slide="1"><h2>How brine reached the water</h2><p>Waste escaped through corroded wells.</p><p>Mine pumps brine down 38 wells</p><p>${step}</p></section>`;
  const pageFile = storeFile('graphic.html', pageHtml, 'page-file');
  const original = storeFile('march.html', version('Tap water turns salty'), 'original-file');
  const updated = storeFile('april.html', version('Tap water turns brackish'), 'updated-file');
  const graph = {
    nodes: [
      { id: 'page', type: 'documentSource', name: 'Graphic', config: { fileId: pageFile.id, html: { keepCode: true } }, position: { x: 0, y: 0 } },
      { id: 'original', type: 'documentSource', name: 'March', config: { fileId: original.id }, position: { x: 0, y: 200 } },
      { id: 'updated', type: 'documentSource', name: 'April', config: { fileId: updated.id }, position: { x: 0, y: 400 } },
      { id: 'update', type: 'update', config: {}, position: { x: 340, y: 180 } },
      { id: 'out', type: 'output', config: { format: 'html', fullDocument: true, inlineAssets: true }, position: { x: 680, y: 180 } },
    ],
    edges: [
      { id: 'e1', source: 'page', sourcePort: 'document', target: 'update', targetPort: 'page' },
      { id: 'e2', source: 'original', sourcePort: 'document', target: 'update', targetPort: 'original' },
      { id: 'e3', source: 'updated', sourcePort: 'document', target: 'update', targetPort: 'updated' },
      { id: 'e4', source: 'update', sourcePort: 'document', target: 'out', targetPort: 'document' },
    ],
  };
  const file = toProjectFile({ graph, files: { [pageFile.id]: pageFile, [original.id]: original, [updated.id]: updated }, library: seedLibrary() });
  await page.goto('/');
  await page.getByLabel('Project file').setInputFiles({ name: 'graphic.node-cms.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
  await expect(node(page, 'update')).toContainText('1 of 1 change made');

  await node(page, 'update').click();
  await expect(inspector(page)).toContainText('4 of the original’s 4 pieces of text were recognised in the page, 2 of them in its code (text a script writes).');
  await expect(inspector(page)).toContainText('Changed in the page’s code (a script writes it)');
  await node(page, 'out').click();
  await expect(preview(page).locator('#steps li').nth(1)).toHaveText('Tap water turns brackish');
  await node(page, 'update').click();
  await inspector(page).screenshot({ path: 'test-results/update-code-text.png' });
});

test('a change placed by hand (text picked in the page), and by Claude (API mocked), then removed', async ({ page }) => {
  page.on('pageerror', (err) => {
    if (!err.stack?.includes('about:srcdoc')) throw err;
  });
  // The Claude API, answering with the page's block that says the reworded line.
  let asked: { system?: string; model?: string; fallbacks?: unknown } | undefined;
  await page.route('https://api.anthropic.com/**', async (route) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, OPTIONS' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const body = JSON.parse(route.request().postData()!);
    asked = body;
    const request = JSON.parse((body.messages[0].content as string).replace(/^[^{]*/, ''));
    const block = request.page.blocks.find((b: { text: string }) => b.text.includes('north gate'));
    const matches = request.changes.map((c: { id: string }) => ({ change: c.id, target: block.id, new_text: 'We meet at the north gate at 9:30 am', reason: 'The page gives the meeting time in its own words', confidence: 0.9 }));
    await route.fulfill({
      status: 200,
      headers: { ...cors, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: JSON.stringify({ matches }) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } }),
    });
  });
  await page.goto('/');
  await page.getByLabel('Project file').setInputFiles(project());
  await expect(node(page, 'update')).toContainText('1 problem');
  await node(page, 'update').click();
  const changes = inspector(page).getByRole('region', { name: 'Changes' });
  const conflict = changes.locator('.update-change.status-conflict');

  // By hand: pick the page's own line for it, in the page shown without its scripts.
  await conflict.getByRole('button', { name: 'Pick the text in the page' }).click();
  await expect(page.getByRole('region', { name: 'Preview' })).toContainText('Select the text in the page that says “Meet at the north gate at 9:00”');
  await selectText(page, 'We meet at the north gate at 9 am');
  const actions = page.getByRole('dialog', { name: 'Selected text' });
  await actions.getByRole('button', { name: 'Replace with the new version' }).click();
  await expect(node(page, 'update')).not.toContainText('problem');
  await expect(node(page, 'pin-1bdqvr224bo')).toContainText('Replace: Meet at the north gate at 9:00');
  const pins = inspector(page).getByRole('region', { name: 'Places picked' });
  await expect(pins).toContainText('by hand');
  await expect(changes).toContainText('Picked by hand');
  await node(page, 'out').click();
  await expect(preview(page).locator('body')).toContainText('Meet at the north gate at 9:30');

  // Removed: the problem is back, and Claude is offered.
  await node(page, 'update').click();
  await pins.getByRole('button', { name: 'Remove' }).click();
  await expect(node(page, 'update')).toContainText('1 problem');
  await expect(node(page, 'pin-1bdqvr224bo')).toHaveCount(0);

  const claude = inspector(page).getByRole('region', { name: 'Suggest places with Claude' });
  await expect(claude).toContainText('1 change could not be placed');
  await claude.getByLabel('Claude API key').fill('sk-ant-test');
  await claude.getByRole('button', { name: 'Ask Claude' }).click();
  const suggestion = claude.locator('.claude-suggestions li');
  await expect(suggestion).toContainText('At the page’s text: “We meet at the north gate at 9 am” → “We meet at the north gate at 9:30 am”');
  await expect(suggestion).toContainText('The page gives the meeting time in its own words · 90% sure');
  expect(asked?.model).toBe('claude-opus-5-6');
  expect(asked?.fallbacks).toBe('default');
  expect(asked?.system).toContain('Leave out a change rather than guess');
  await suggestion.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/update-claude-suggestions.png' });
  await suggestion.getByRole('button', { name: 'Accept' }).click();
  await expect(node(page, 'update')).not.toContainText('problem');
  await expect(pins).toContainText('suggested by Claude');
  await expect(changes).toContainText('Suggested by Claude: The page gives the meeting time in its own words');
  await expect(claude).toHaveCount(0);
  await node(page, 'out').click();
  await expect(preview(page).locator('body')).toContainText('We meet at the north gate at 9:30 am');
  // The key stays in this browser.
  expect(await page.evaluate(() => localStorage.getItem('node-cms:anthropic-key'))).toBe('sk-ant-test');
});

/** Select `phrase` in the preview, across the text nodes highlights split it into. */
async function selectText(page: Page, phrase: string) {
  await expect(preview(page).locator('body')).toContainText(phrase);
  const frame = (await (await page.locator('iframe[title="Output preview"]').elementHandle())!.contentFrame())!;
  await frame.evaluate((p) => {
    const texts: Text[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n as Text);
    const all = texts.map((t) => t.data).join('');
    const at = all.indexOf(p);
    if (at === -1) throw new Error(`"${p}" not found in the preview`);
    const point = (offset: number): [Text, number] => {
      let seen = 0;
      for (const t of texts) {
        if (offset <= seen + t.data.length) return [t, offset - seen];
        seen += t.data.length;
      }
      throw new Error('past the end');
    };
    const range = document.createRange();
    range.setStart(...point(at));
    range.setEnd(...point(at + p.length));
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  }, phrase);
}
