import { describe, expect, it } from 'vitest';
import { checkPlan } from '../../src/assistant/check';
import { planGraph, type AssistantPlan } from '../../src/assistant/plan';
import { nodeRegistry } from '../../src/engine';
import { seedLibrary } from '../../src/snippets/seed';
import { project } from './helpers';

async function run(operations: AssistantPlan['operations']) {
  const { graph, files } = await project();
  const planned = planGraph(graph, { reply: '', operations }, { registry: nodeRegistry, library: seedLibrary(), files });
  return { planned, check: await checkPlan(graph, planned, { files }) };
}

const tipsChain = (selector: string, expect?: object) => [
  { op: 'add' as const, id: 'sel', type: 'selector', name: 'Tips', config: { mode: 'css', selector }, ...(expect && { expect }) },
  { op: 'add' as const, id: 'snip', type: 'snippet', config: { custom: { className: 'boxed', wrap: 'div' } } },
  { op: 'connect' as const, from: 'source', to: 'sel' },
  { op: 'connect' as const, from: 'sel', to: 'snip' },
  { op: 'disconnect' as const, from: 'source', to: 'out' },
  { op: 'connect' as const, from: 'snip', to: 'out' },
];

describe('running a plan before it is recommended', () => {
  it('recommends a plan whose nodes work and meet what the model expected', async () => {
    const { check, planned } = await run(tipsChain('h2', { matches: 2 }));
    expect(check.findings.filter((f) => f.severity !== 'info')).toEqual([]);
    expect(check.verdict).toBe('ready');
    expect(check.selectors).toEqual([{ nodeId: planned.added[0], label: `Selector “Tips” (${planned.added[0]})`, matches: 2 }]);
    expect(check.outputs[0].before!.headings).toBe(3);
    expect(check.outputs[0].after!.headings).toBe(3);
  });

  it('refuses a selector that matches nothing, and says what the document has', async () => {
    const { check } = await run(tipsChain('.callout'));
    expect(check.verdict).toBe('not-recommended');
    const finding = check.findings.find((f) => /matches nothing/.test(f.message))!;
    expect(finding.message).toMatch(/The document has headings h1 “Garden guide”, h2 “Watering”, h2 “Prices”; elements .*table×1.*; classes \.intro, \.tip/);
  });

  it('refuses a plan that does not do what the model said it would', async () => {
    const { check } = await run(tipsChain('h2', { matches: { min: 3 } }));
    expect(check.verdict).toBe('not-recommended');
    expect(check.findings.map((f) => f.message)).toContain(`Selector “Tips” (selector-3): expected at least 3 matches, found 2`);
    const page = await run([{ op: 'configure', node: 'out', config: {}, expect: { contains: 'Harvest' } }]);
    expect(page.check.findings.map((f) => f.message)).toContain('Output (out): expected its result to contain “Harvest”, and it does not');
  });

  it('refuses new nodes that are not connected or lead to no Output, and settings that cannot work', async () => {
    const loose = await run([{ op: 'add', id: 'sel', type: 'selector', config: { mode: 'css', selector: 'h2' } }]);
    expect(loose.check.findings.map((f) => f.message)).toContain('Selector (selector-3) is not connected to anything');
    const deadEnd = await run([{ op: 'add', id: 'sel', type: 'selector', config: { mode: 'css', selector: 'h2' } }, { op: 'connect', from: 'source', to: 'sel' }]);
    expect(deadEnd.check.findings[0].message).toMatch(/does not lead to an Output/);
    const bad = await run([{ op: 'configure', node: 'out', config: { format: 'pdf' } }]);
    expect(bad.check.findings.map((f) => f.message)).toContain('out: "format" must be "html", "json" or "slides"');
    const steps = await run([{ op: 'remove', node: 'ghost' }]);
    expect(steps.check.findings[0].message).toBe('A step could not be done: Remove ghost: There is no node “ghost”');
  });

  it('refuses a plan that breaks what worked or adds problems', async () => {
    const broken = await run([{ op: 'disconnect', from: 'source', to: 'out' }]);
    expect(broken.check.verdict).toBe('not-recommended');
    expect(broken.check.findings[0].message).toMatch(/^Output \(out\) waits/);
    const problems = await run(tipsChain('h2').map((op) => (op.op === 'add' && op.type === 'selector' ? { ...op, config: { ...op.config, expect: { min: 5 } } } : op)));
    expect(problems.check.findings.map((f) => f.message).join('\n')).toMatch(/Found 2 matches, expected at least 5/);
  });

  it('lets through what only the person can do, as “needs you”', async () => {
    const { check } = await run([
      { op: 'add', id: 'pt', type: 'selector', config: { mode: 'point' } },
      { op: 'add', id: 'ins', type: 'object', config: { content: { kind: 'text', text: 'New paragraph' } } },
      { op: 'connect', from: 'source', to: 'pt' },
      { op: 'connect', from: 'pt', fromPort: 'point', to: 'ins', toPort: 'where' },
      { op: 'disconnect', from: 'source', to: 'out' },
      { op: 'connect', from: 'ins', to: 'out' },
    ]);
    expect(check.findings.filter((f) => f.severity === 'block')).toEqual([]);
    expect(check.verdict).toBe('needs-you');
    expect(check.findings.find((f) => f.severity === 'needs-you')!.message).toMatch(/click in the preview/);
  });
});
