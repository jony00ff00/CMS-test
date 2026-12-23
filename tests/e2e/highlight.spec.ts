import { expect, test, type Page } from '@playwright/test';

const node = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);
const card = (page: Page, id: string) => page.getByTestId(`node-${id}`);

test.beforeEach(async ({ page }) => {
  page.on('pageerror', (err) => {
    throw err;
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'HTML example' }).click();
  await expect(node(page, 'output-4')).toContainText('OK');
});

test('highlight nodes: inspector button, H for several, a glow and thicker outline, saved, undone', async ({ page }) => {
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await node(page, 'selector-2').click();
  await inspector.getByRole('button', { name: 'Highlight', exact: true }).click();
  await expect(card(page, 'selector-2')).toHaveClass(/is-highlighted/);
  await expect(inspector.getByRole('button', { name: 'Highlighted' })).toHaveAttribute('aria-pressed', 'true');

  // The look: an outline at least 3 px wide and a glow (box-shadow) others do not have.
  const style = await card(page, 'selector-2').evaluate((el) => {
    const s = getComputedStyle(el);
    return { outline: parseFloat(s.outlineWidth), shadow: s.boxShadow };
  });
  expect(style.outline).toBeGreaterThanOrEqual(3);
  expect(style.shadow).toContain('26px');
  await expect(card(page, 'snippet-3')).not.toHaveClass(/is-highlighted/);

  // H highlights every selected node (Shift-click adds one).
  await node(page, 'snippet-3').click();
  await node(page, 'output-4').click({ modifiers: ['Shift'] });
  await page.keyboard.press('h');
  await expect(card(page, 'snippet-3')).toHaveClass(/is-highlighted/);
  await expect(card(page, 'output-4')).toHaveClass(/is-highlighted/);
  await expect(page.locator('.react-flow__minimap-node.is-highlighted')).toHaveCount(3);

  // Clear the selection and look at it.
  const pane = (await page.locator('.react-flow__pane').boundingBox())!;
  await page.mouse.click(pane.x + pane.width / 2, pane.y + pane.height - 60);
  await expect(card(page, 'output-4')).not.toHaveClass(/is-selected/);
  await page.screenshot({ path: 'test-results/highlighted-nodes.png' });

  // Saved with the project (autosave), and the results never re-ran (still OK).
  await expect.poll(() => page.evaluate(() => localStorage.getItem('node-cms:project') ?? '')).toMatch(/"highlighted": ?true/);
  await expect(node(page, 'output-4')).toContainText('OK');

  // H again on a highlighted node takes it off; undo puts it back.
  await node(page, 'output-4').click();
  await page.keyboard.press('h');
  await expect(card(page, 'output-4')).not.toHaveClass(/is-highlighted/);
  await page.keyboard.press('Control+z');
  await expect(card(page, 'output-4')).toHaveClass(/is-highlighted/);

  // H typed in a field is just a letter.
  await inspector.getByLabel('Name').fill('');
  await inspector.getByLabel('Name').pressSequentially('h');
  await expect(card(page, 'output-4')).toHaveClass(/is-highlighted/);
});
