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
function project() {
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
  const file = toProjectFile({ graph, files: { [pageFile.id]: pageFile, [original.id]: original, [updated.id]: updated }, library: seedLibrary() });
  return { name: 'update.node-cms.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) };
}

test('Update from new version: changes made in a hand-made page, the rest listed', async ({ page }) => {
  page.on('pageerror', (err) => {
    throw err;
  });
  await page.goto('/');
  await page.getByLabel('Project file').setInputFiles(project());
  await expect(node(page, 'update')).toContainText('9 of 14 changes made');
  await expect(node(page, 'update')).toContainText('3 problems');
  await expect(node(page, 'out')).toContainText('3 problems before this page');

  // The page: the deck's changes made, its own markup and script kept.
  await node(page, 'out').click();
  await expect(preview(page).locator('.subtitle')).toHaveText('Spring meeting, April 2026');
  await expect(preview(page).locator('.goals strong')).toHaveText('60');
  await expect(preview(page).locator('#last-year')).toHaveCount(0);
  await expect(preview(page).locator('#year')).toHaveText(String(new Date().getFullYear()));

  // The node's list of changes, and what it recognised in the page.
  await node(page, 'update').click();
  const changes = inspector(page).getByRole('region', { name: 'Changes' });
  await expect(changes).toContainText('14 differences: 9 made in the page, 5 need you.');
  await expect(changes.locator('.update-change.status-conflict')).toContainText('Meet at the north gate at 9:0030');
  await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Recognised' }).click();
  await expect(preview(page).locator('[data-cms-match]').first()).toBeVisible();
  expect(await preview(page).locator('[data-cms-match]').count()).toBeGreaterThan(20);
  await page.screenshot({ path: 'test-results/update-node.png' });

  // Skipping the reworded line clears its problem; the rest stay.
  await changes.locator('.update-change.status-conflict').getByRole('button', { name: 'Skip' }).click();
  await expect(node(page, 'update')).toContainText('2 problems');
  await expect(changes.locator('.update-change.status-skipped')).toContainText('Left as it is (skipped)');
  await changes.locator('.update-change.status-skipped').getByRole('button', { name: 'Undo skip' }).click();
  await expect(node(page, 'update')).toContainText('3 problems');
});
