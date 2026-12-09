import { expect, test, type Page } from '@playwright/test';

const box = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!;

async function open(page: Page) {
  page.on('pageerror', (err) => {
    throw err;
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'HTML example' }).click();
  await expect(page.locator('.react-flow__node[data-id="output-4"]')).toContainText('OK');
}

test.describe('upright window (tablet)', () => {
  test.use({ viewport: { width: 820, height: 1180 } });

  test('the palette is across the top, the inspector and preview side by side at the bottom', async ({ page }) => {
    await open(page);
    await page.locator('.react-flow__node[data-id="selector-2"]').click();
    await expect(page.locator('.app')).toHaveClass(/portrait/);
    const palette = await box(page, '.palette');
    const canvas = await box(page, '.canvas');
    const inspector = await box(page, '.inspector');
    const preview = await box(page, '.preview');
    expect(palette.y).toBe(0);
    expect(palette.width).toBe(820);
    expect(canvas.y).toBeGreaterThanOrEqual(palette.y + palette.height - 1);
    expect(inspector.y).toBeGreaterThan(canvas.y + canvas.height - 2);
    expect(Math.abs(inspector.y - preview.y)).toBeLessThan(2);
    expect(preview.x).toBeGreaterThan(inspector.x);
    expect(await page.evaluate(() => document.scrollingElement!.scrollHeight)).toBe(1180);
    await page.screenshot({ path: 'test-results/portrait-tablet.png' });

    // The dock's top edge resizes it (up: taller).
    const resizer = page.getByRole('separator', { name: 'Resize the inspector and preview' });
    await resizer.focus();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await expect.poll(async () => (await box(page, '.inspector')).y).toBeLessThan(inspector.y - 30);
    // The preview's left edge still sets its width.
    await page.getByRole('separator', { name: 'Resize the preview' }).focus();
    await page.keyboard.press('ArrowLeft');
    await expect.poll(async () => (await box(page, '.preview')).width).toBeGreaterThan(preview.width + 10);

    // Minimised: the palette is a low bar at the top, the inspector a strip at the dock's left.
    await page.getByRole('button', { name: 'Minimise the nodes panel' }).click();
    await page.getByRole('button', { name: 'Minimise the inspector panel' }).click();
    const rail = await box(page, '.panel-rail.palette');
    expect(rail.height).toBeLessThan(40);
    expect(rail.width).toBe(820);
    expect((await box(page, '.panel-rail.inspector')).width).toBeLessThan(40);
    expect((await box(page, '.preview')).width).toBeGreaterThan(700);
    await page.screenshot({ path: 'test-results/portrait-tablet-minimised.png' });
    await page.getByRole('button', { name: 'Show the nodes panel' }).click();
    await page.getByRole('button', { name: 'Show the inspector panel' }).click();
    await expect(page.locator('.palette.panel')).toBeVisible();
  });
});

test.describe('upright window (phone)', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the inspector sits above the preview; nothing scrolls the page', async ({ page }) => {
    await open(page);
    await page.locator('.react-flow__node[data-id="selector-2"]').click();
    await expect(page.locator('.app')).toHaveClass(/narrow/);
    const inspector = await box(page, '.inspector');
    const preview = await box(page, '.preview');
    expect(inspector.width).toBe(390);
    expect(preview.width).toBe(390);
    expect(preview.y).toBeGreaterThanOrEqual(inspector.y + inspector.height - 1);
    expect(await page.evaluate(() => document.scrollingElement!.scrollHeight)).toBe(844);
    // The canvas buttons wrap; the project toolbar is at the bottom of the canvas.
    const examples = await box(page, '.react-flow__panel.top.left');
    const project = await box(page, '.react-flow__panel.top.right');
    expect(examples.x + examples.width).toBeLessThanOrEqual(390);
    expect(project.y).toBeGreaterThan(examples.y + examples.height);
    await page.screenshot({ path: 'test-results/portrait-phone.png' });

    // Both minimised: two low bars at the bottom, the canvas gets the room.
    const canvas = await box(page, '.canvas');
    await page.getByRole('button', { name: 'Minimise the inspector panel' }).click();
    await page.getByRole('button', { name: 'Minimise the preview panel' }).click();
    await expect.poll(async () => (await box(page, '.canvas')).height).toBeGreaterThan(canvas.height + 200);
    await expect(page.getByRole('button', { name: 'Show the preview panel' })).toBeVisible();
    await page.screenshot({ path: 'test-results/portrait-phone-minimised.png' });
  });
});
