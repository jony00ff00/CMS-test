import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GraphEvaluator, nodeRegistry, serialize } from '../../src/engine';
import { parseProject } from '../../src/store/project';
import { applyToFiles, applyToProject, prepareFiles, prepareProject } from '../../scripts/update-matches';

const example = readFileSync('examples/update-from-deck.node-cms.json', 'utf8');

describe('npm run matches (Claude Code on your own computer)', () => {
  it('prepares a request from a project: the line the page words differently', async () => {
    const run = await prepareProject(example);
    expect(run.error).toBeUndefined();
    expect(run.nodeId).toBe('update');
    expect(run.request!.changes).toEqual([
      expect.objectContaining({ old: 'Meet at the north gate at 9:00', new: 'Meet at the north gate at 9:30', status: 'found, but the page words it differently', guess: expect.objectContaining({ block: 'b20' }) }),
    ]);
    expect(run.request!.page.blocks.find((b) => b.id === 'b20')!.text).toBe('We meet at the north gate at 9 am');
    expect((await prepareProject(example, 'nope')).error).toBe('No “Update from new version” node “nope” (there are: update)');
  });

  it('applies an answer to the project: a Selector and a pin, and the page then has every change', async () => {
    const { request } = await prepareProject(example);
    const change = request!.changes[0];
    const r = await applyToProject(example, {
      format: 'node-cms-update-matches', version: 1, request: request!.id,
      matches: [{ change: change.id, target: 'b20', text: 'north gate at 9 am', new_text: 'north gate at 9:30 am', reason: 'Same meeting time', confidence: 0.9 }],
    });
    expect(r.error).toBeUndefined();
    expect(r.errors).toEqual([]);
    expect(r.report!.every((c) => c.status === 'applied')).toBe(true);
    const { project } = parseProject(r.text!);
    const pin = project.graph.nodes.find((n) => n.type === 'selector')!;
    expect(pin.name).toBe('Replace: Meet at the north gate at 9:00');
    expect(project.graph.edges).toContainEqual(expect.objectContaining({ source: 'page', target: pin.id }));
    expect(project.graph.edges).toContainEqual(expect.objectContaining({ source: pin.id, target: 'update', targetPort: 'targets' }));
    const { results } = await new GraphEvaluator(nodeRegistry).evaluate(project.graph, { files: project.files });
    expect(results.result.outputs.html as string).toContain('We meet at the north gate at 9:30 am');
    expect(results.result.problems ?? []).toEqual([]);
    expect(results.result.upstreamProblems ?? []).toEqual([]);
    // Nothing left to ask.
    expect((await prepareProject(r.text!)).request).toBeUndefined();
  });

  it('leaves out pairs below the confidence asked for', async () => {
    const { request } = await prepareProject(example);
    const r = await applyToProject(example, { matches: [{ change: request!.changes[0].id, target: 'b20', reason: 'Maybe', confidence: 0.4 }] });
    expect(r.skipped).toBe(1);
    expect(r.accepted).toEqual([]);
  });

  it('works with the three files: the updated page', async () => {
    const { project } = parseProject(example);
    const file = (id: string) => {
      const f = project.files[(project.graph.nodes.find((n) => n.id === id)!.config as { fileId: string }).fileId];
      return { name: f.name, data: f.data as string | Uint8Array };
    };
    const input = { page: file('page'), original: file('original'), updated: file('updated') };
    const { request, page } = await prepareFiles(input);
    expect(request!.changes).toHaveLength(1);
    expect(serialize(page)).toContain('north gate at 9 am');
    const r = await applyToFiles(input, { matches: [{ change: request!.changes[0].id, target: 'b20', text: 'north gate at 9 am', new_text: 'north gate at 9:30 am', reason: 'Same', confidence: 0.9 }] });
    expect(r.html).toContain('We meet at the north gate at 9:30 am');
    expect(r.html).toMatch(/^<!DOCTYPE html>/i);
    expect(r.report.filter((c) => c.status !== 'applied')).toEqual([]);
  });
});
