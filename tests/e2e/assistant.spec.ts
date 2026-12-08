import { expect, test, type Page } from '@playwright/test';

const node = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);
const assistant = (page: Page) => page.getByRole('region', { name: 'Assistant' });

const GOOD = {
  reply: 'I gave every paragraph a class.',
  operations: [
    { op: 'add', id: 'sel', type: 'selector', name: 'Paragraphs', config: { mode: 'css', selector: 'p' }, expect: { matches: { min: 1 } } },
    { op: 'add', id: 'snip', type: 'snippet', config: { custom: { className: 'from-model', wrap: 'none' } } },
    { op: 'connect', from: 'documentSource-1', to: 'sel' },
    { op: 'connect', from: 'sel', to: 'snip' },
    { op: 'connect', from: 'snip', to: 'output-4' },
  ],
};
/** The same, but its Selector picks a class the document does not have and one step cannot be done. */
const WRONG = {
  reply: 'I gave every tip a class.',
  operations: [
    { ...GOOD.operations[0], name: 'Tips', config: { mode: 'css', selector: '.tips' } },
    ...GOOD.operations.slice(1),
    { op: 'connect', from: 'sel', to: 'nowhere' },
  ],
};
/** A point the person has to pick in the preview. */
const POINT = {
  reply: 'Click where the note goes.',
  operations: [
    { op: 'add', id: 'where', type: 'selector', name: 'Where', config: { mode: 'point' } },
    { op: 'add', id: 'note', type: 'object', name: 'Note', config: { content: { kind: 'text', text: 'Hello' } } },
    { op: 'connect', from: 'documentSource-1', to: 'where' },
    { op: 'connect', from: 'where', fromPort: 'point', to: 'note', toPort: 'where' },
    { op: 'connect', from: 'note', to: 'output-4' },
  ],
};

/** A fake Ollama on localhost: its model list, and the answers in turn (the last one repeats); requests are recorded. */
async function fakeServer(page: Page, answers: object[]) {
  const requests: { messages: { role: string; content: string }[] }[] = [];
  await page.route('http://localhost:11434/v1/**', async (route) => {
    const url = route.request().url();
    if (url.endsWith('/models')) return route.fulfill({ json: { data: [{ id: 'qwen2.5-coder:7b' }, { id: 'llama3.1:8b' }] } });
    requests.push(route.request().postDataJSON());
    const answer = answers[Math.min(requests.length - 1, answers.length - 1)];
    return route.fulfill({ json: { choices: [{ message: { content: JSON.stringify(answer) } }] } });
  });
  return requests;
}

async function open(page: Page) {
  page.on('pageerror', (err) => {
    throw err;
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'HTML example' }).click();
  await expect(node(page, 'output-4')).toContainText('OK');
  await page.getByRole('button', { name: '✦ Assistant' }).click();
  const panel = assistant(page);
  await panel.getByRole('button', { name: 'Find models' }).click();
  await expect(panel.getByLabel('Model')).toHaveValue('llama3.1:8b');
  await panel.getByLabel('Model').selectOption('qwen2.5-coder:7b');
  return panel;
}

const ask = async (panel: ReturnType<typeof assistant>, request: string) => {
  await panel.getByLabel('Ask the assistant').fill(request);
  await panel.getByLabel('Ask the assistant').press('Enter');
};

test('a wrong plan goes back to the model; the corrected one is checked, applied and undone', async ({ page }) => {
  const requests = await fakeServer(page, [WRONG, GOOD]);
  const panel = await open(page);
  await ask(panel, 'Make every paragraph stand out');
  await expect(panel.getByText('I gave every paragraph a class.')).toBeVisible();
  expect(requests).toHaveLength(2);
  // The model saw the documents' contents, and was told why its first plan was not offered.
  expect(requests[0].messages[0].content).toContain('documentSource-1 [documentSource: Document Source]');
  expect(requests[0].messages[0].content).toContain('<<<DOCUMENT TEXT');
  expect(requests[0].messages.at(-1)!.content).toBe('Make every paragraph stand out');
  expect(requests[1].messages.at(-1)!.content).toMatch(/not offered/);
  expect(requests[1].messages.at(-1)!.content).toMatch(/nowhere/);
  await expect(panel.getByLabel('Plan check')).toContainText('Checked: ready to apply');
  await expect(panel.getByLabel('Plan check')).toContainText(/“Paragraphs” \(selector-5\): \d+ matches/);
  await page.screenshot({ path: 'test-results/assistant-proposal.png' });

  // Nothing changed until Apply.
  await expect(node(page, 'selector-5')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Apply' }).click();
  await expect(node(page, 'selector-5')).toContainText('Paragraphs');
  await expect(node(page, 'snippet-6')).toBeVisible();
  await expect(panel.getByText('Applied (Undo takes it back)')).toBeVisible();
  await expect(node(page, 'output-4')).toContainText('OK');
  await expect(page.frameLocator('iframe[title="Output preview"]').locator('p.from-model').first()).toBeVisible();
  await page.screenshot({ path: 'test-results/assistant-applied.png' });

  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(node(page, 'selector-5')).toHaveCount(0);
});

test('a plan that stays wrong is not recommended and cannot be applied', async ({ page }) => {
  const requests = await fakeServer(page, [WRONG]);
  const panel = await open(page);
  await ask(panel, 'Make the tips stand out');
  await expect(panel.getByText('I gave every tip a class.')).toBeVisible();
  // The same reasons twice: it stops asking.
  expect(requests).toHaveLength(2);
  const check = panel.getByLabel('Plan check');
  await expect(check).toContainText('Not recommended');
  await expect(check.getByLabel('Why it is not recommended')).toContainText('nowhere');
  await expect(check.getByLabel('Why it is not recommended')).toContainText('matches nothing');
  await expect(panel.getByRole('button', { name: 'Apply' })).toBeDisabled();
  await page.screenshot({ path: 'test-results/assistant-not-recommended.png' });
  await expect(node(page, 'selector-5')).toHaveCount(0);
});

test('a plan that needs a point picked by hand says so and can be applied', async ({ page }) => {
  await fakeServer(page, [POINT]);
  const panel = await open(page);
  await ask(panel, 'Add a note');
  await expect(panel.getByText('Click where the note goes.')).toBeVisible();
  const check = panel.getByLabel('Plan check');
  await expect(check).toContainText('Checked: works once you do what is listed');
  await expect(check.getByLabel('What you need to do')).toBeVisible();
  await page.screenshot({ path: 'test-results/assistant-needs-you.png' });
  await panel.getByRole('button', { name: 'Apply' }).click();
  await expect(node(page, 'selector-5')).toContainText('Where');
});

test('the assistant shows what it sees, and asks before sending documents to another computer', async ({ page }) => {
  const requests = await fakeServer(page, [GOOD]);
  await page.route('https://models.example.net/v1/**', (route) =>
    route.fulfill({ json: { choices: [{ message: { content: JSON.stringify(GOOD) } }] } }));
  const panel = await open(page);
  await panel.getByText('Show what the assistant sees').click();
  await expect(panel.getByLabel('What the assistant sees')).toContainText('DOCUMENT TEXT');
  await panel.getByLabel('Context size').selectOption('8000');

  await panel.getByLabel('Server address').fill('https://models.example.net/v1');
  await ask(panel, 'Make every paragraph stand out');
  const dialog = panel.getByRole('alertdialog', { name: 'Send to another computer?' });
  await expect(dialog).toContainText('models.example.net');
  await page.screenshot({ path: 'test-results/assistant-remote.png' });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await ask(panel, 'Make every paragraph stand out');
  await dialog.getByRole('button', { name: /Send/ }).click();
  await expect(panel.getByText('I gave every paragraph a class.')).toBeVisible();
  // Agreed once for this address: not asked again.
  await ask(panel, 'Again');
  await expect(panel.getByText('I gave every paragraph a class.')).toHaveCount(2);
  await expect(dialog).toHaveCount(0);
  expect(requests).toHaveLength(0);
});

test('the assistant says how to fix a server it cannot reach', async ({ page }) => {
  await page.route('http://localhost:11434/v1/**', (route) => route.abort('connectionrefused'));
  await page.goto('/');
  await page.getByRole('button', { name: '✦ Assistant' }).click();
  const panel = assistant(page);
  await panel.getByRole('button', { name: 'Find models' }).click();
  await expect(panel.getByRole('alert')).toContainText('set OLLAMA_ORIGINS to include http://localhost:4173');
});
