import { expect, test, type Page } from '@playwright/test';

const KIT_URL = 'https://jony00ff00.github.io/storyboard-assist/kit/snippets.json';
const node = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);
const inspector = (page: Page) => page.getByRole('complementary', { name: 'Inspector' });
const preview = (page: Page) => page.frameLocator('iframe[title="Output preview"]');

/** A small library shaped like the storyboard kit (the real one is made by storyboard-assist's make_kit.py). */
const kit = {
  'sb-chart': [
    {
      kind: 'snippet',
      id: 'sb-chart',
      name: 'Storyboard: chart frame',
      version: 1,
      mode: 'append',
      template:
        '<figure class="sb-fig" data-sb-suggestion="{{params.suggestion}}"><div class="sb-fig-frame">Chart</div><figcaption>{{params.claim}}</figcaption></figure>',
      params: [
        { name: 'claim', type: 'text', label: 'Claim', default: 'What the chart shows' },
        { name: 'suggestion', type: 'text', label: 'Suggestion id', default: '' },
      ],
      css: '.sb-fig { border: 2px dashed #0f766e; padding: 0.75rem; margin: 1rem 0; } .sb-fig-frame { height: 6rem; background: #ccfbf1; display: grid; place-items: center; }',
    },
  ],
};

test.beforeEach(async ({ page }) => {
  page.on('pageerror', (err) => {
    throw err;
  });
  await page.route(KIT_URL, (route) => route.fulfill({ json: kit, headers: { 'access-control-allow-origin': '*' } }));
  await page.route('https://example.org/missing.json', (route) => route.fulfill({ status: 404, body: 'Not found' }));
  await page.goto('/');
  await page.getByRole('button', { name: 'HTML example' }).click();
});

test('loads snippets from the storyboard kit and uses one in a Snippet node', async ({ page }) => {
  await page.getByRole('button', { name: 'Load snippets…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Load snippets' });
  await expect(dialog.getByLabel('Address')).toHaveValue(KIT_URL);
  await page.screenshot({ path: 'test-results/load-snippets-dialog.png' });

  // A wrong address keeps the dialog open with the reason.
  await dialog.getByLabel('Address').fill('https://example.org/missing.json');
  await dialog.getByRole('button', { name: 'Load' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Could not load it: the server answered 404');
  await dialog.getByRole('button', { name: 'Use the storyboard kit' }).click();
  await dialog.getByRole('button', { name: 'Load' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('status').filter({ hasText: 'Snippets from' })).toContainText(
    'Snippets from jony00ff00.github.io: 1 new snippet (Storyboard: chart frame).',
  );

  await node(page, 'snippet-3').click();
  await inspector(page).getByLabel('Snippet', { exact: true }).selectOption('sb-chart');
  await inspector(page).getByLabel('Claim').fill('Rainfall doubled in March');
  await expect(preview(page).locator('figure.sb-fig figcaption').first()).toHaveText('Rainfall doubled in March');
  await page.screenshot({ path: 'test-results/load-snippets-used.png' });

  // Loading again changes nothing.
  await page.getByRole('button', { name: 'Load snippets…' }).click();
  await dialog.getByRole('button', { name: 'Load' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Snippets from' })).toContainText('the library already has all of them');
});
