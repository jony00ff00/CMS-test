import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';

const fixture = (name: string) => join(import.meta.dirname, '..', 'fixtures', name);
const node = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);
const preview = (page: Page) => page.frameLocator('iframe[title="Output preview"]');
const inspector = (page: Page) => page.getByRole('complementary', { name: 'Inspector' });
/** Answer “Bring in this deck as…” (default: full slides). */
async function bringIn(page: Page, as = 'Full slides with layout') {
  const dialog = page.getByRole('dialog', { name: 'Bring in this deck as…' });
  await dialog.getByRole('radio', { name: new RegExp(`^${as}`) }).check();
  await dialog.getByRole('button', { name: 'Bring in' }).click();
}

test.beforeEach(async ({ page }) => {
  page.on('pageerror', (err) => {
    throw err;
  });
  await page.goto('/');
});

test('a PowerPoint deck is a document source: one section per slide, ready for selectors and snippets', async ({ page }) => {
  await page.getByRole('button', { name: 'HTML example' }).click();
  await node(page, 'documentSource-1').click();
  await inspector(page).getByLabel('File').setInputFiles(fixture('sample.pptx'));
  await bringIn(page);
  await expect(node(page, 'documentSource-1')).toContainText('sample.pptx · 14 of 15 slides (1 hidden)');
  await expect(preview(page).locator('section.slide')).toHaveCount(14);
  await expect(preview(page).locator('section.slide[data-slide="4"] li li li')).toHaveText('And now PowerPoint');
  await expect(preview(page).locator('aside.speaker-notes').first()).toHaveText('Talk about getting started.');

  // The example's Selector (h2) and Callout snippet work on slide titles as on any document.
  await node(page, 'output-4').click();
  await expect(preview(page).locator('section.slide h2').first()).toBeVisible();
  await expect(preview(page).locator('.callout h2')).toHaveCount(14);
  await page.screenshot({ path: 'test-results/pptx-source.png' });
});

test('tables, pictures and charts from a deck show in the preview', async ({ page }) => {
  await page.getByRole('button', { name: 'HTML example' }).click();
  await node(page, 'documentSource-1').click();
  await inspector(page).getByLabel('File').setInputFiles(fixture('sample.pptx'));
  await bringIn(page);
  await expect(inspector(page)).not.toContainText('a chart is shown as a table of its data');
  const slide = (n: number) => preview(page).locator(`section.slide[data-slide="${n}"]`);
  await expect(slide(13).locator('td[colspan="3"]')).toHaveText('Everything else');
  const img = slide(14).locator('a[href="https://example.com/"] img[alt="Logo"]');
  await expect(img).toBeVisible();
  // The picture's data came along (it is a real, loaded image).
  await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(2);
  await expect(slide(15).locator('figure.slide-chart figcaption')).toHaveText('Growth');
  await expect(slide(15).locator('figure.slide-chart .slide-chart-drawing')).toHaveAttribute('aria-label', 'Chart: Growth');
  await expect(slide(15).locator('tbody tr')).toHaveCount(3);
  await slide(13).scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/pptx-table-picture-chart.png' });
});

test('choose slides, notes and hidden slides in the Document Source', async ({ page }) => {
  await page.getByRole('button', { name: 'HTML example' }).click();
  await node(page, 'documentSource-1').click();
  await inspector(page).getByLabel('File').setInputFiles(fixture('sample.pptx'));
  await bringIn(page);
  const list = inspector(page).getByRole('list', { name: 'Slides in the deck' });
  await expect(list.getByRole('listitem')).toHaveCount(15);
  const tick = (n: number) => list.getByRole('listitem').nth(n - 1).getByRole('checkbox');
  await expect(tick(6)).toBeDisabled(); // hidden
  await expect(list.getByRole('listitem').nth(5)).toContainText('Hidden extra');

  // Untick slide 2: the range is written for you.
  await tick(2).uncheck();
  await expect(inspector(page).getByLabel('Which slides')).toHaveValue('1, 3-5, 7-15');
  await expect(node(page, 'documentSource-1')).toContainText('13 of 15 slides');
  await expect(preview(page).locator('section.slide[data-slide="2"]')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/pptx-slide-options.png' });

  // Hidden slides can be included; then ticking slide 2 again includes everything: no range needed.
  await inspector(page).getByLabel('Include hidden slides').check();
  await expect(tick(6)).toBeEnabled();
  await tick(6).check();
  await tick(2).check();
  await expect(inspector(page).getByLabel('Which slides')).toHaveValue('');
  await expect(preview(page).locator('section.slide')).toHaveCount(15);
  await expect(preview(page).locator('section.slide[data-hidden]')).toHaveCount(1);

  // Type a range; turn notes and the slide look off.
  await inspector(page).getByLabel('Which slides').fill('13-15');
  await expect(preview(page).locator('section.slide')).toHaveCount(3);
  await expect(list.getByRole('listitem').nth(0).getByRole('checkbox')).not.toBeChecked();
  await inspector(page).getByLabel('Which slides').fill('2-5');
  await expect(preview(page).locator('aside.speaker-notes')).toHaveCount(3);
  await inspector(page).getByLabel('Speaker notes').uncheck();
  await expect(preview(page).locator('aside.speaker-notes')).toHaveCount(0);
  const card = preview(page).locator('section.slide').first();
  await expect(card).toHaveCSS('border-top-style', 'solid');
  await inspector(page).getByLabel('Look like slides').uncheck();
  await expect(card).toHaveCSS('border-top-style', 'none');
});

test('a Selector picks slides by number or title, and their titles, content or notes', async ({ page }) => {
  await page.getByRole('button', { name: 'HTML example' }).click();
  await node(page, 'documentSource-1').click();
  await inspector(page).getByLabel('File').setInputFiles(fixture('sample.pptx'));
  await bringIn(page);
  await expect(node(page, 'documentSource-1')).toContainText('sample.pptx');

  await node(page, 'selector-2').click();
  await inspector(page).getByLabel('Select by').selectOption({ label: 'Slides (from a .pptx)' });
  await expect(inspector(page)).toContainText("This document has 14 of the deck's 15 slides");
  await expect(node(page, 'selector-2')).toContainText('Slides · all slides · 14 matches');

  await inspector(page).getByLabel('Title contains').fill('topic');
  await inspector(page).getByLabel('Select', { exact: true }).selectOption('title');
  await expect(node(page, 'selector-2')).toContainText('Slide titles · all slides titled “topic” · 5 matches');
  await expect(preview(page).locator('[data-cms-match]')).toHaveCount(5);

  await inspector(page).getByLabel('Title contains').fill('');
  await inspector(page).getByLabel('Which slides').fill('2-6');
  await inspector(page).getByLabel('Select', { exact: true }).selectOption('notes');
  await expect(node(page, 'selector-2')).toContainText('Speaker notes · slides 2-6 · 3 matches');
  await expect(inspector(page)).toContainText('Slide 6 is not in the document');
  await expect(inspector(page)).toContainText('Slide 4 has no speaker notes');
  await preview(page).locator('[data-cms-match]').first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/pptx-slide-selector.png' });

  // The Callout snippet now wraps each slide's notes.
  await node(page, 'output-4').click();
  await expect(preview(page).locator('.callout aside.speaker-notes, aside.speaker-notes .callout, .callout .speaker-notes')).toHaveCount(3);
});

test('export as a slide deck: one slide at a time, keys to move, N for notes, #3 opens slide 3', async ({ page, browser }) => {
  await page.getByRole('button', { name: 'HTML example' }).click();
  await node(page, 'documentSource-1').click();
  await inspector(page).getByLabel('File').setInputFiles(fixture('sample.pptx'));
  await bringIn(page);
  await node(page, 'output-4').click();
  await inspector(page).getByLabel('Export as').selectOption('slides');
  await expect(node(page, 'output-4')).toContainText('Slide deck · 14 slides');

  const deck = preview(page);
  const current = deck.locator('section.slide.cms-current');
  const count = deck.locator('.cms-deck-count');
  await expect(count).toHaveText('1 / 14');
  await expect(current).toHaveAttribute('data-slide', '1');
  await expect(deck.locator('section.slide:visible')).toHaveCount(1);
  await expect(deck.getByRole('button', { name: 'Previous slide' })).toBeDisabled();

  // Keys work once the deck has the focus (a click on it).
  await current.click();
  await page.keyboard.press('ArrowRight');
  await expect(current).toHaveAttribute('data-slide', '2');
  await expect(deck.locator('aside.speaker-notes:visible')).toHaveCount(0);
  await page.keyboard.press('n');
  await expect(deck.locator('aside.speaker-notes:visible')).toHaveText('Talk about getting started.');
  await expect(deck.getByRole('button', { name: 'Notes' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('End');
  await expect(count).toHaveText('14 / 14');
  await expect(current).toHaveAttribute('data-slide', '15');
  await expect(deck.getByRole('button', { name: 'Next slide' })).toBeDisabled();
  await deck.getByRole('button', { name: 'Previous slide' }).click();
  await expect(current).toHaveAttribute('data-slide', '14');
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(current).toHaveAttribute('data-slide', '4');
  await page.screenshot({ path: 'test-results/pptx-slide-deck.png' });

  // The downloaded file works on its own, and #3 in its address opens the third slide.
  const [download] = await Promise.all([page.waitForEvent('download'), inspector(page).getByRole('button', { name: 'Download HTML' }).click()]);
  expect(download.suggestedFilename()).toBe('sample.slides.html');
  // Downloads are stored without an extension: give it one, so the browser opens it as a page.
  const file = join(test.info().outputDir, 'deck.html');
  await download.saveAs(file);
  const other = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  await other.goto(`file://${file}#3`);
  await expect(other.locator('.cms-deck-count')).toHaveText('3 / 14');
  await expect(other.locator('section.slide.cms-current h2')).toHaveText('Pricing');
  await other.keyboard.press('ArrowRight');
  await expect(other).toHaveURL(/#4$/);
  await other.screenshot({ path: 'test-results/pptx-slide-deck-file.png' });
});

test('any document can be a slide deck: a new slide at each heading', async ({ page }) => {
  await page.getByRole('button', { name: 'HTML example' }).click();
  await node(page, 'output-4').click();
  await inspector(page).getByLabel('Export as').selectOption('slides');
  await expect(node(page, 'output-4')).toContainText('Slide deck · 3 slides');
  await expect(inspector(page)).toContainText('a new slide starts at each top-level heading');
  await expect(preview(page).locator('section.slide.cms-current h1')).toHaveText('Field Guide to Node Gardens');
});

test('the preview of a deck shows the slide in view and moves to the next slide or a typed number', async ({ page }) => {
  await page.getByRole('button', { name: 'HTML example' }).click();
  await node(page, 'documentSource-1').click();
  await inspector(page).getByLabel('File').setInputFiles(fixture('sample.pptx'));
  await bringIn(page);
  await expect(preview(page).locator('section.slide')).toHaveCount(14);

  const nav = page.getByRole('region', { name: 'Preview' }).getByRole('navigation', { name: 'Slides' });
  const number = nav.getByLabel('Slide number');
  // Slide 6 is hidden, so the deck's numbering has a gap: the bar also says which of the 14 this is.
  await expect(number).toHaveValue('1');
  await expect(nav).toContainText('(1 of 14)');
  await expect(nav.getByRole('button', { name: 'Previous slide' })).toBeDisabled();
  // In the top right corner of the preview.
  const frame = (await page.locator('iframe[title="Output preview"]').boundingBox())!;
  const bar = (await nav.boundingBox())!;
  expect(bar.y - frame.y).toBeLessThan(20);
  expect(frame.x + frame.width - (bar.x + bar.width)).toBeLessThan(40);

  const topOf = (n: number) => preview(page).locator(`section.slide[data-slide="${n}"]`).evaluate((el) => Math.round(el.getBoundingClientRect().top));
  await nav.getByRole('button', { name: 'Next slide' }).click();
  await expect(number).toHaveValue('2');
  expect(Math.abs(await topOf(2))).toBeLessThan(4);

  // Type a number: Enter goes there.
  await number.fill('9');
  await number.press('Enter');
  await expect(number).toHaveValue('9');
  await expect(nav).toContainText('(8 of 14)');
  expect(Math.abs(await topOf(9))).toBeLessThan(4);
  // Next skips the hidden slide's number.
  await number.fill('5');
  await number.press('Enter');
  await nav.getByRole('button', { name: 'Next slide' }).click();
  await expect(number).toHaveValue('7');

  // A slide that is not in the document: an error, nothing moves; Escape puts the current number back.
  await number.fill('6');
  await number.press('Enter');
  await expect(nav.getByRole('alert')).toHaveText('No slide 6: 1-5, 7-15');
  await expect(number).toHaveAttribute('aria-invalid', 'true');
  await page.screenshot({ path: 'test-results/slide-nav-error.png' });
  await number.press('Escape');
  await expect(number).toHaveValue('7');
  await expect(nav.getByRole('alert')).toHaveCount(0);

  // Near the end the page cannot bring slide 14 to the top: it still says 14, not the last slide.
  await number.fill('14');
  await number.press('Enter');
  await expect(number).toHaveValue('14');
  await page.waitForTimeout(150);
  await expect(number).toHaveValue('14');

  // Scrolling the preview itself updates the number.
  await preview(page).locator('section.slide[data-slide="12"]').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await expect(number).toHaveValue('12');
  await page.screenshot({ path: 'test-results/slide-nav.png' });

  // A slide deck Output: the bar drives the deck viewer, which shows one slide at a time.
  await node(page, 'output-4').click();
  await inspector(page).getByLabel('Export as').selectOption('slides');
  const current = preview(page).locator('section.slide.cms-current');
  await expect(current).toHaveAttribute('data-slide', '1');
  await expect(number).toHaveValue('1');
  await nav.getByRole('button', { name: 'Next slide' }).click();
  await expect(current).toHaveAttribute('data-slide', '2');
  await expect(number).toHaveValue('2');
  await number.fill('14');
  await number.press('Enter');
  await expect(current).toHaveAttribute('data-slide', '14');
  // The deck's own keys move it too, and the bar follows.
  await current.click();
  await page.keyboard.press('ArrowRight');
  await expect(current).toHaveAttribute('data-slide', '15');
  await expect(number).toHaveValue('15');
  await expect(nav.getByRole('button', { name: 'Next slide' })).toBeDisabled();

  // Not a deck: no bar.
  await node(page, 'documentSource-1').click();
  await inspector(page).getByLabel('File').setInputFiles(fixture('sample.html'));
  await expect(nav).toHaveCount(0);
});

test('a deck can be brought in as full slides, text only, or text and pictures, and changed later', async ({ page }) => {
  await page.getByRole('button', { name: 'HTML example' }).click();
  await node(page, 'documentSource-1').click();
  // Cancelling keeps the file there was.
  await inspector(page).getByLabel('File').setInputFiles(fixture('sample.pptx'));
  await page.getByRole('dialog', { name: 'Bring in this deck as…' }).getByRole('button', { name: 'Cancel' }).click();
  await expect(node(page, 'documentSource-1')).toContainText('example.html');

  await inspector(page).getByLabel('File').setInputFiles(fixture('sample.pptx'));
  await page.screenshot({ path: 'test-results/pptx-bring-in-dialog.png' });
  await bringIn(page, 'Text only');
  await expect(preview(page).locator('section.slide')).toHaveCount(14);
  await expect(preview(page).locator('li, table, img')).toHaveCount(0);
  await expect(preview(page).locator('section.slide[data-slide="13"]')).toContainText('Source · File · Document');
  const slides = inspector(page).getByRole('group', { name: 'Slides' });
  await expect(slides.getByLabel('Bring in')).toHaveValue('text');

  // No slide breaks: one run of paragraphs.
  await slides.getByLabel('Keep slide breaks').uncheck();
  await expect(preview(page).locator('section')).toHaveCount(0);
  await expect(preview(page).locator('p').first()).toHaveText('Field Guide to Node Gardens');

  await slides.getByLabel('Bring in').selectOption('textImages');
  await expect(preview(page).locator('img[alt="Logo"]')).toHaveCount(1);
  await slides.getByLabel('Bring in').selectOption('slides');
  await expect(preview(page).locator('section.slide[data-slide="4"] li li li')).toHaveText('And now PowerPoint');
  // The dialog's last answer is the next deck's default.
  await inspector(page).getByLabel('File').setInputFiles(fixture('sample.pptx'));
  await expect(page.getByRole('dialog', { name: 'Bring in this deck as…' }).getByRole('radio', { name: /^Text only/ })).toBeChecked();
});

test('an Output writes the flow’s changes back into the deck as a .pptx', async ({ page }) => {
  await page.getByRole('button', { name: 'HTML example' }).click();
  await node(page, 'documentSource-1').click();
  await inspector(page).getByLabel('File').setInputFiles(fixture('sample.pptx'));
  await bringIn(page);
  await expect(node(page, 'documentSource-1')).toContainText('sample.pptx');
  // The example's Selector picks h2: make it pick one list item, and the Snippet replace it with new text.
  await node(page, 'selector-2').click();
  await inspector(page).getByLabel('CSS selector').fill('section.slide[data-slide="3"] li:first-child');
  await node(page, 'output-4').click();
  await inspector(page).getByLabel('Export as').selectOption('pptx');
  await expect(node(page, 'output-4')).toContainText('PowerPoint · 15 slides');
  await expect(inspector(page).getByRole('status', { name: 'Deck changes' })).toContainText('15 slides.');
  await inspector(page).screenshot({ path: 'test-results/pptx-export-inspector.png' });

  const [download] = await Promise.all([page.waitForEvent('download'), inspector(page).getByRole('button', { name: 'Download PowerPoint' }).click()]);
  expect(download.suggestedFilename()).toBe('sample.edited.pptx');
  const { readFileSync } = await import('node:fs');
  const { importPptx, buildTextIndex } = await import('../../src/engine');
  const deck = await importPptx(new Uint8Array(readFileSync((await download.path())!)));
  expect(deck.meta.pptx!.slideCount).toBe(15);
  // The Callout snippet wrapped the item: its text is in the deck, the other slides as they were.
  expect(buildTextIndex(deck.tree).text).toContain('The basic plan costs nothing');
  expect(deck.meta.pptx!.slides.map((s) => s.title)).toContain('Our logo');
});

test('the Simple view asks how to bring in a deck and saves a page as the deck', async ({ page }) => {
  await page.getByRole('group', { name: 'Editor' }).getByRole('button', { name: 'Simple' }).click();
  await page.getByLabel('Document', { exact: true }).setInputFiles(fixture('sample.pptx'));
  await bringIn(page, 'Text and pictures');
  const card = page.getByRole('listitem', { name: /sample\.pptx/ });
  await expect(card.getByLabel('Bring in')).toHaveValue('textImages');
  const saveAs = page.getByLabel('Save as');
  await expect(saveAs.locator('option[value="pptx"]')).toHaveAttribute('disabled', '');
  await card.getByLabel('Bring in').selectOption('slides');
  await expect(saveAs.locator('option[value="pptx"]')).not.toHaveAttribute('disabled');
  await saveAs.selectOption('pptx');
  await expect(page.locator('.page-file')).toContainText('sample.edited.pptx');
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('.page-bar').getByRole('button', { name: 'Download', exact: true }).click()]);
  expect(download.suggestedFilename()).toBe('sample.edited.pptx');
  await page.screenshot({ path: 'test-results/pptx-simple-view.png' });
});

test('slides as on the slide: shapes at their places with the deck’s look, text shrunk to fit', async ({ page }) => {
  await page.getByRole('button', { name: 'HTML example' }).click();
  await node(page, 'documentSource-1').click();
  await inspector(page).getByLabel('File').setInputFiles(fixture('look.pptx'));
  await bringIn(page);
  await expect(preview(page).locator('section.slide')).toHaveCount(4);
  const slides = inspector(page).getByRole('group', { name: 'Slides' });
  await slides.getByLabel('Show slides').selectOption('slide');
  const first = preview(page).locator('section.pptx-slide[data-slide="1"]');
  await expect(first).toBeVisible();
  // 16:9, and the title sits in the top part of the slide in the deck's green.
  const box = (await first.boundingBox())!;
  const title = first.locator('h2');
  const t = (await title.boundingBox())!;
  expect(t.y - box.y).toBeLessThan(box.width * 0.15);
  expect(t.x - box.x).toBeGreaterThan(box.width * 0.04);
  await expect(title).toHaveCSS('color', 'rgb(46, 107, 63)');
  await expect(title).toHaveCSS('font-family', /Georgia/);
  // The master's bar is drawn, its text is not part of the page's text.
  const bars = await first.locator('.pptx-deco').evaluateAll((els) =>
    els.filter((el) => getComputedStyle(el, '::before').backgroundColor === 'rgb(46, 107, 63)').map((el) => el.getBoundingClientRect().width / el.parentElement!.getBoundingClientRect().width),
  );
  expect(bars).toContain(1);
  await expect(first).not.toContainText('Garden Club');
  // The long text on slide 4 is shrunk until it fits its box.
  const long = preview(page).locator('section[data-slide="4"] .pptx-text').nth(1);
  await long.scrollIntoViewIfNeeded();
  await expect.poll(() => long.evaluate((el) => Number(getComputedStyle(el).getPropertyValue('--fit') || 1))).toBeLessThan(1);
  expect(await long.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  await expect(slides.getByLabel('Shrink text that does not fit its box')).toBeChecked();
  await first.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/pptx-as-on-slide.png' });

  // As a slide deck, at the deck's own shape.
  await node(page, 'output-4').click();
  await inspector(page).getByLabel('Export as').selectOption('slides');
  const current = preview(page).locator('section.slide.cms-current');
  await expect(current).toHaveAttribute('data-slide', '1');
  // (The example's Callout snippet wraps the title: the wrapper steps aside, the title keeps its place.)
  const shown = (await current.boundingBox())!;
  expect(Math.abs(shown.width / shown.height - 16 / 9)).toBeLessThan(0.05);
  await page.screenshot({ path: 'test-results/pptx-as-on-slide-deck.png' });
});

test('the Simple view shows a deck as on the slide', async ({ page }) => {
  await page.getByRole('group', { name: 'Editor' }).getByRole('button', { name: 'Simple' }).click();
  await page.getByLabel('Document', { exact: true }).setInputFiles(fixture('look.pptx'));
  await bringIn(page);
  const card = page.getByRole('listitem', { name: /look\.pptx/ });
  await card.getByLabel('Show slides').selectOption('slide');
  const frame = page.frameLocator('.page-preview iframe');
  await expect(frame.locator('section.pptx-slide')).toHaveCount(4);
  await expect(frame.locator('section.pptx-slide[data-slide="2"] li span')).toHaveCSS('color', 'rgb(192, 57, 43)');
  await page.screenshot({ path: 'test-results/pptx-simple-as-on-slide.png' });
});

test('an Output makes a new deck from any page and a slide template (L6)', async ({ page }) => {
  await page.getByRole('button', { name: 'HTML example' }).click();
  await node(page, 'output-4').click();
  await inspector(page).getByLabel('Export as').selectOption('pptx');
  await inspector(page).getByLabel('Slide template').setInputFiles(fixture('template.pptx'));
  await expect(node(page, 'output-4')).toContainText(/PowerPoint · \d+ slides from template\.pptx/);
  await expect(inspector(page).locator('.slide-template strong')).toHaveText('template.pptx');
  await inspector(page).screenshot({ path: 'test-results/pptx-template-inspector.png' });
  const [download] = await Promise.all([page.waitForEvent('download'), inspector(page).getByRole('button', { name: 'Download PowerPoint' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^[^.]+\.pptx$/);
  const { readFileSync } = await import('node:fs');
  const { importPptx } = await import('../../src/engine');
  const deck = await importPptx(new Uint8Array(readFileSync((await download.path())!)));
  expect(deck.meta.pptx!.slideCount).toBeGreaterThan(1);
  expect(deck.meta.pptx!.slides.every((s) => ['Title Slide', 'Title and Content', 'Section Header', 'Two Content', 'Picture with Caption', 'Title Only'].includes(s.layout ?? ''))).toBe(true);
});

test('the Simple view saves a Word page as a deck from a slide template (L6)', async ({ page }) => {
  await page.getByRole('group', { name: 'Editor' }).getByRole('button', { name: 'Simple' }).click();
  await page.getByLabel('Document', { exact: true }).setInputFiles(fixture('sample.docx'));
  const saveAs = page.getByLabel('Save as');
  await saveAs.selectOption('template');
  await page.locator('.pages-step').getByLabel('Slide template').setInputFiles(fixture('template.pptx'));
  await expect(page.locator('.page-file')).toContainText('sample.pptx');
  await expect(page.getByText('Template: template.pptx')).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('.page-bar').getByRole('button', { name: 'Download', exact: true }).click()]);
  expect(download.suggestedFilename()).toBe('sample.pptx');
  await page.screenshot({ path: 'test-results/pptx-template-simple.png' });
});

test('video, sound, charts and SmartArt in the preview (L7)', async ({ page }) => {
  await page.getByRole('button', { name: 'HTML example' }).click();
  await node(page, 'documentSource-1').click();
  await inspector(page).getByLabel('File').setInputFiles(fixture('media.pptx'));
  await bringIn(page);
  await expect(preview(page).locator('video[controls]')).toHaveCount(1);
  await expect(preview(page).locator('audio[controls]')).toHaveCount(1);
  await expect(preview(page).locator('.slide-chart-drawing[role="img"]')).toHaveCount(2);
  await inspector(page).getByRole('group', { name: 'Slides' }).getByLabel('Show slides').selectOption('slide');
  const art = preview(page).locator('section.pptx-slide[data-slide="5"]');
  await expect(art.locator('.pptx-deco')).toHaveCount(3);
  // The SmartArt's list is still the page's text, but out of sight; its boxes are drawn.
  const list = art.locator('.slide-smartart li').first();
  expect((await list.boundingBox())!.width).toBeLessThanOrEqual(1);
  const chart = preview(page).locator('section.pptx-slide[data-slide="3"] .slide-chart-drawing');
  expect((await chart.boundingBox())!.height).toBeGreaterThan(100);
  await chart.scrollIntoViewIfNeeded();
  await page.locator('.preview-frame').first().screenshot({ path: 'test-results/pptx-media-preview.png' });
});
