import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GraphEvaluator, nodeRegistry } from '../../src/engine';
import { parseProject } from '../../src/store/project';
import { buildUpdateExample, PROJECT_FILE } from '../../scripts/make-example-update';

describe('example: a page updated from a new version of its deck', () => {
  it('makes the deck’s changes in the page and lists the reworded line', async () => {
    const { project, warnings } = parseProject(readFileSync(PROJECT_FILE, 'utf8'));
    expect(warnings).toEqual([]);
    const { results } = await new GraphEvaluator(nodeRegistry).evaluate(project.graph, { files: project.files });
    expect(results.update.info).toMatchObject({ changes: 14, applied: 13, found: 23, units: 24 });
    expect(results.update.problems).toEqual(['Slide 4 “Volunteer days”: “Meet at the north gate at 9:00” changed, but the page’s wording differs there']);
    const html = results.result.outputs.html as string;
    expect(html).toContain('Spring meeting, April 2026');
    expect(html).toContain('<li>Start a compost project</li>');
    expect(html).toContain('<h2>Workshops</h2>');
    expect(html).not.toContain('Last year');
    expect(html).toContain('Everything we agreed at the spring meeting');
  });

  it('the committed project file is up to date (run `npm run example:update` after changing the example)', () => {
    expect(JSON.parse(readFileSync(PROJECT_FILE, 'utf8'))).toEqual(JSON.parse(JSON.stringify(buildUpdateExample())));
  });
});
