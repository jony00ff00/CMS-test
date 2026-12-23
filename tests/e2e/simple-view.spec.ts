import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

// A 2×2 blue PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNk+M/AwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');

const pagePreview = (page: Page) => page.frameLocator('iframe[title^="Page preview"]');
const step = (page: Page, name: string) => page.getByRole('region', { name });

async function openSimple(page: Page, example: 'Two outputs' | 'Two documents') {
  await page.getByRole('group', { name: 'Editor' }).getByRole('button', { name: 'Simple' }).click();
  await expect(page.getByRole('heading', { name: 'Start from' })).toBeVisible();
  await page.getByRole('button', { name: example }).click();
  await expect(page.getByRole('tablist', { name: 'Pages' })).toBeVisible({ timeout: 30_000 });
}

test.beforeEach(async ({ page }) => {
  page.on('pageerror', (err) => {
    // A page's own script may fail on content it does not expect (the scrolly without steps); the editor must not.
    if (!err.stack?.includes('about:srcdoc')) throw err;
  });
  page.on('dialog', (d) => void d.accept());
  await page.goto('/');
});

test('"Two outputs" in the Simple view: one document, the additions per page, preview and downloads', async ({ page }) => {
  await openSimple(page, 'Two outputs');
  const docs = step(page, 'Documents');
  await expect(docs.getByRole('listitem')).toHaveCount(1);
  await expect(docs.getByRole('listitem').first()).toContainText('garden-year.docx · Main document');

  const additions = step(page, 'Additions');
  await expect(additions.getByRole('listitem', { name: 'Charts' })).toContainText('Interactive page: Chart (interactive)');
  const dawn = additions.getByRole('listitem', { name: /^Picture: The vegetable beds at dawn/ });
  await expect(dawn).toContainText('After the first paragraph');
  await expect(dawn).toContainText('Static page: picture');
  await expect(dawn).toContainText('Interactive page: video');

  // Pages: the static page first, then the interactive one with videos.
  const tabs = page.getByRole('tablist', { name: 'Pages' });
  await expect(tabs.getByRole('tab')).toHaveText(['Static page', 'Interactive page']);
  await expect(pagePreview(page).locator('figure.cms-chart svg')).toHaveCount(3);
  await expect(pagePreview(page).locator('video')).toHaveCount(0);
  await tabs.getByRole('tab', { name: 'Interactive page' }).click();
  await expect(pagePreview(page).locator('video')).toHaveCount(3);
  await page.screenshot({ path: 'test-results/simple-view-two-outputs.png' });

  const one = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  expect((await one).suggestedFilename()).toBe('garden-year-interactive.html');
  const zip = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download all (.zip)' }).click();
  const zipped = await zip;
  expect(zipped.suggestedFilename()).toBe('garden-year-pages.zip');
  const bytes = readFileSync((await zipped.path())!);
  expect(bytes.subarray(0, 2).toString()).toBe('PK');

  // Changing a caption for the static page only.
  await dawn.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(dawn.getByRole('tab', { name: 'Static page' })).toHaveAttribute('aria-selected', 'true');
  await dawn.getByLabel('Caption').fill('Sunrise over the beds.');
  await dawn.getByLabel('Caption').press('Enter');
  await tabs.getByRole('tab', { name: 'Static page' }).click();
  await expect(pagePreview(page).locator('figcaption').first()).toHaveText('Sunrise over the beds.');

  // Back to the nodes: the same project.
  await page.getByRole('group', { name: 'Editor' }).getByRole('button', { name: 'Nodes' }).click();
  await expect(page.locator('.react-flow__node[data-id="media"]')).toBeVisible();
});

test('"Two documents": replacing the Word file shows the problems on both pages, and undo brings it back', async ({ page }) => {
  await openSimple(page, 'Two documents');
  const docs = step(page, 'Documents');
  await expect(docs.getByRole('listitem', { name: 'Scrolly code (HTML)' })).toContainText('Page code (HTML template)');
  const text = docs.getByRole('listitem', { name: 'Scrolly text (Word)' });
  await expect(text).toContainText('Text (from Word)');
  await expect(docs.getByRole('row')).toHaveCount(5);
  await expect(step(page, 'Additions').getByRole('listitem', { name: 'Leaves out graphic and its code' })).toContainText('Static page');
  await page.screenshot({ path: 'test-results/simple-view-two-documents.png' });

  // Another Word file, without the kicker, title and dek styles.
  await text.getByLabel('Replace Scrolly text (Word)').setInputFiles('examples/two-outputs/garden-year.docx');
  await expect(text).toContainText('garden-year.docx');
  const problems = page.getByRole('alert');
  await expect(problems).toContainText(/problems? on this page/);
  await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeDisabled();
  await expect(page.getByRole('tablist', { name: 'Pages' }).locator('.problem-count').first()).toBeVisible();
  await problems.getByRole('button', { name: 'Show' }).first().click();
  await expect(docs.getByRole('row').filter({ hasText: 'Kicker' }).locator('.error-text')).toHaveCount(1);
  await page.screenshot({ path: 'test-results/simple-view-problems.png' });

  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(text).toContainText('ge16-scrolly-short-text.docx');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeEnabled();
});

test('adding a picture by clicking in the page, on one page only, then removing it', async ({ page }) => {
  await openSimple(page, 'Two documents');
  const additions = step(page, 'Additions');
  const before = await additions.getByRole('listitem').count();
  await additions.getByRole('button', { name: '+ Add a picture, video or text…' }).click();
  const form = page.getByRole('group', { name: 'Add to the pages' });
  await form.getByLabel('Picture file').setInputFiles({ name: 'blue.png', mimeType: 'image/png', buffer: PNG });
  await form.getByLabel('Description for people who cannot see it (alt text)').fill('A blue square');
  await form.getByLabel('Static page').uncheck();
  await form.getByLabel('Click in the preview').check();
  await pagePreview(page).getByText('Nobody won Malaysia').click();
  await page.getByRole('dialog', { name: 'Place here' }).getByRole('button', { name: /^Before this/ }).click();
  await expect(form).toContainText('Before “Nobody won Malaysia');
  await expect(pagePreview(page).getByText('Insertion goes here')).toBeVisible();
  await page.screenshot({ path: 'test-results/simple-view-pick.png' });
  await form.getByRole('button', { name: 'Add', exact: true }).click();

  const added = additions.getByRole('listitem', { name: 'Picture: A blue square' });
  await expect(added).toContainText('Interactive page');
  await expect(added).toContainText('only');
  await expect(additions.getByRole('listitem')).toHaveCount(before + 1);
  await expect(pagePreview(page).locator('img[alt="A blue square"]')).toHaveCount(1);
  await page.getByRole('tablist', { name: 'Pages' }).getByRole('tab', { name: 'Static page' }).click();
  await expect(pagePreview(page).locator('.gs-static')).toHaveCount(1);
  await expect(pagePreview(page).locator('img[alt="A blue square"]')).toHaveCount(0);

  // In the node editor it is an Insert node before the interactive page.
  await page.getByRole('group', { name: 'Editor' }).getByRole('button', { name: 'Nodes' }).click();
  await expect(page.locator('.react-flow__node').filter({ hasText: 'Added in Simple view' })).toBeVisible();
  await page.getByRole('group', { name: 'Editor' }).getByRole('button', { name: 'Simple' }).click();

  await step(page, 'Additions').getByRole('listitem', { name: 'Picture: A blue square' }).getByRole('button', { name: 'Remove' }).click();
  await expect(step(page, 'Additions').getByRole('listitem')).toHaveCount(before);
  await page.getByRole('group', { name: 'Editor' }).getByRole('button', { name: 'Nodes' }).click();
  await expect(page.locator('.react-flow__node').filter({ hasText: 'Added in Simple view' })).toHaveCount(0);
});

test('adding a page makes a new page variant that can have its own additions', async ({ page }) => {
  await openSimple(page, 'Two outputs');
  await page.getByRole('button', { name: '+ Add a page' }).click();
  const form = page.getByRole('group', { name: 'Add a page' });
  await form.getByLabel('Name of the new page').fill('Newsletter');
  await form.getByRole('button', { name: 'Add page' }).click();
  const tabs = page.getByRole('tablist', { name: 'Pages' });
  await expect(tabs.getByRole('tab', { name: 'Newsletter' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('garden-year-newsletter.html')).toBeVisible();

  const rain = step(page, 'Additions').getByRole('listitem', { name: /^Picture: Rain falling/ });
  await rain.getByRole('button', { name: 'Edit', exact: true }).click();
  await rain.getByLabel('Newsletter').uncheck();
  await expect(rain.locator('.pills')).not.toContainText('Newsletter');
  await expect(rain.locator('.pills')).toContainText('only');
  await expect(pagePreview(page).locator('figcaption', { hasText: 'Autumn rain' })).toHaveCount(0);
  await tabs.getByRole('tab', { name: 'Static page' }).click();
  await expect(pagePreview(page).locator('figcaption', { hasText: 'Autumn rain' })).toHaveCount(1);
});

test('the Simple view in its own window, next to the node editor', async ({ page }) => {
  await openSimple(page, 'Two outputs');
  const popup = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Open in new window' }).click();
  const win = await popup;
  await expect(win.getByRole('button', { name: 'Back to the editor window' })).toBeVisible();
  await expect(win.getByRole('tablist', { name: 'Pages' })).toBeVisible();
  // The editor window shows the nodes meanwhile; both show the same project.
  await expect(page.locator('.react-flow__node[data-id="media"]')).toBeVisible();
  await page.locator('.react-flow__node[data-id="static"]').click();
  await win.getByRole('button', { name: 'Back to the editor window' }).click();
  await expect(page.getByRole('tablist', { name: 'Pages' })).toBeVisible();
});

test('starting from one document', async ({ page }) => {
  await page.getByRole('group', { name: 'Editor' }).getByRole('button', { name: 'Simple' }).click();
  await page.getByLabel('Document', { exact: true }).setInputFiles({ name: 'notes.html', mimeType: 'text/html', buffer: Buffer.from('<h1>Notes</h1><p>First words.</p><h2>More</h2><p>Second words.</p>') });
  await expect(step(page, 'Documents').getByRole('listitem')).toContainText('notes.html · Main document');
  await expect(pagePreview(page).locator('h1')).toHaveText('Notes');
  await page.screenshot({ path: 'test-results/simple-view-one-document.png' });
});

test('a deck’s page preview shows the slide in view and moves to the next slide or a typed number', async ({ page }) => {
  await page.getByRole('group', { name: 'Editor' }).getByRole('button', { name: 'Simple' }).click();
  await page.getByLabel('Document', { exact: true }).setInputFiles('tests/fixtures/sample.pptx');
  await page.getByRole('dialog', { name: 'Bring in this deck as…' }).getByRole('button', { name: 'Bring in' }).click();
  await expect(pagePreview(page).locator('section.slide')).toHaveCount(14);

  const nav = page.locator('.page-preview').getByRole('navigation', { name: 'Slides' });
  const number = nav.getByLabel('Slide number');
  await expect(number).toHaveValue('1');
  await expect(nav).toContainText('(1 of 14)');
  // Over the top right corner of the page preview.
  const frame = (await page.locator('iframe[title^="Page preview"]').boundingBox())!;
  const bar = (await nav.boundingBox())!;
  expect(bar.y - frame.y).toBeLessThan(20);
  expect(frame.x + frame.width - (bar.x + bar.width)).toBeLessThan(40);

  const topOf = (n: number) => pagePreview(page).locator(`section.slide[data-slide="${n}"]`).evaluate((el) => Math.round(el.getBoundingClientRect().top));
  await nav.getByRole('button', { name: 'Next slide' }).click();
  await expect(number).toHaveValue('2');
  expect(Math.abs(await topOf(2))).toBeLessThan(4);
  await number.fill('8');
  await number.press('Enter');
  await expect(number).toHaveValue('8');
  expect(Math.abs(await topOf(8))).toBeLessThan(4);
  await number.fill('6');
  await number.press('Enter');
  await expect(nav.getByRole('alert')).toHaveText('No slide 6: 1-5, 7-15');
  await number.press('Escape');
  await pagePreview(page).locator('section.slide[data-slide="11"]').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await expect(number).toHaveValue('11');
  await page.screenshot({ path: 'test-results/simple-view-slide-nav.png' });

  // The download is the page without the preview's script.
  const download = page.waitForEvent('download');
  await step(page, 'Pages').getByRole('button', { name: 'Download', exact: true }).click();
  const html = readFileSync(await (await download).path(), 'utf8');
  expect(html).toContain('data-slide="11"');
  expect(html).not.toContain('cms-preview');
});
