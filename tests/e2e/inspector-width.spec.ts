import { expect, test } from '@playwright/test';

// The inspector shows each node's settings in full: nothing runs past its right edge (its header buttons wrap under a
// long title instead), for every node of the examples.
test('the inspector is wide enough for every node’s settings', async ({ page }) => {
  page.on('dialog', (d) => d.accept());
  await page.goto('/');
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  for (const [example, first] of [['HTML example', 'documentSource-1'], ['Two outputs', 'word'], ['Update a page', 'original']]) {
    await page.getByRole('button', { name: example }).first().click();
    await expect(page.locator(`.react-flow__node[data-id="${first}"]`)).toBeVisible();
    const nodes = page.locator('.react-flow__node:not([data-id^="group:"]):not([data-id^="note:"])');
    for (const id of await nodes.evaluateAll((ns) => ns.map((n) => n.getAttribute('data-id')!))) {
      await page.locator(`.react-flow__node[data-id="${id}"]`).click({ force: true });
      await expect(inspector.locator('.inspector-head')).toBeVisible();
      const over = await inspector.evaluate((el) => {
        const right = el.getBoundingClientRect().right;
        return Math.max(el.scrollWidth - el.clientWidth, ...[...el.querySelectorAll('*')].map((c) => Math.round(c.getBoundingClientRect().right - right)));
      });
      expect(over, `${example}: ${id}`).toBeLessThanOrEqual(0);
    }
  }
  expect((await inspector.boundingBox())!.width).toBe(400);
  await page.getByRole('button', { name: 'HTML example' }).first().click();
  await page.locator('.react-flow__node[data-id="documentSource-1"]').click({ force: true });
  await expect(inspector.getByText('documentSource-1')).toBeVisible();
  await inspector.screenshot({ path: 'test-results/inspector-width.png' });
});
