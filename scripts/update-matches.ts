// "Update from new version" with Claude Code on your own computer: Claude places the changes the node could not.
//
//   npm run matches -- prepare <project.node-cms.json> [--node <id>] [--out <request.json>]
//   npm run matches -- apply <project.node-cms.json> <answer.json> [--node <id>] [--min <0-1>] [--out <project>]
//
// or with the three files and no project:
//
//   npm run matches -- prepare --page page.html --original march.pptx --updated april.pptx [--slides 1-3] [--no-code] [--out …]
//   npm run matches -- apply --page page.html --original march.pptx --updated april.pptx <answer.json> --out updated.html
//
// `prepare` writes the request (the changes not placed, the page's text as blocks, its scripts' strings and the
// instructions); Claude writes the answer next to it (`.claude/skills/update-matches/SKILL.md` says how); `apply` checks
// the answer and adds the pairs: in a project as Selectors on the page and pins on the node (open the project in the app
// to see and change them), with files as the updated page.
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
  addPins, GraphEvaluator, importSource, nodeRegistry, readMatchAnswer, serialize, suggestionPlaces, updateFromVersion,
  matchRequest, type CmsDocument, type MatchRequest, type MatchSuggestion, type UpdateChange,
} from '../src/engine';
import { updateMatchRequest } from '../src/engine/nodes/update';
import { parseProject, toProjectFile } from '../src/store/project';

export interface ProjectRun {
  request?: MatchRequest;
  page?: CmsDocument;
  nodeId: string;
  error?: string;
}

/** Evaluate a project and make the request for one update node (the first, unless named). */
export async function prepareProject(text: string, nodeId?: string): Promise<ProjectRun & { project: ReturnType<typeof parseProject>['project'] }> {
  const { project } = parseProject(text);
  const updates = project.graph.nodes.filter((n) => n.type === 'update');
  const node = nodeId ? updates.find((n) => n.id === nodeId) : updates[0];
  if (!node) return { project, nodeId: nodeId ?? '', error: nodeId ? `No “Update from new version” node “${nodeId}” (there are: ${updates.map((n) => n.id).join(', ') || 'none'})` : 'The project has no “Update from new version” node' };
  const { results } = await new GraphEvaluator(nodeRegistry).evaluate(project.graph, { files: project.files });
  const r = results[node.id];
  if (r?.status !== 'ok') return { project, nodeId: node.id, error: `The node does not run (${r?.status ?? 'not run'}${r?.message ? `: ${r.message}` : ''})` };
  const pageSource = project.graph.edges.find((e) => e.target === node.id && e.targetPort === 'page');
  const sourceNode = project.graph.nodes.find((n) => n.id === pageSource?.source);
  const fileId = (sourceNode?.config as { fileId?: string } | undefined)?.fileId;
  const made = await updateMatchRequest(project.graph, results, node.id, fileId ? project.files[fileId]?.name : undefined);
  return { project, nodeId: node.id, ...made };
}

/** Add an answer's pairs to the project: Selectors on the page and pins. Returns the new project file's text. */
export async function applyToProject(text: string, answer: unknown, options: { nodeId?: string; min?: number } = {}) {
  const run = await prepareProject(text, options.nodeId);
  if (run.error) return { error: run.error };
  if (!run.request || !run.page) return { error: 'Nothing to place: every change was found (or decided)' };
  const { suggestions, errors } = readMatchAnswer(run.request, run.page, answer);
  const kept = suggestions.filter((s) => (s.confidence ?? 1) >= (options.min ?? 0.5));
  const skipped = suggestions.length - kept.length;
  const { graph, error } = addPins(run.project.graph, run.nodeId, run.page, suggestionPlaces(kept));
  if (error) return { error };
  const out = JSON.stringify(toProjectFile({ ...run.project, graph }), null, 1);
  // What the node makes of it now.
  const { results } = await new GraphEvaluator(nodeRegistry).evaluate(graph, { files: run.project.files });
  const report = (results[run.nodeId]?.outputs.report as UpdateChange[] | undefined) ?? [];
  return { text: out, accepted: kept, skipped, errors, report };
}

export interface FilesInput {
  page: { name: string; data: string | Uint8Array };
  original: { name: string; data: string | Uint8Array };
  updated: { name: string; data: string | Uint8Array };
  keepCode?: boolean;
  /** Which slides of the decks to compare ("1-3, 5"). */
  slides?: string;
}

async function documents(input: FilesInput) {
  const read = async (f: FilesInput['page'], keepCode = false) => await importSource(f, { html: { keepCode }, ...(input.slides && { pptx: { slides: input.slides } }) });
  return { page: await read(input.page, input.keepCode ?? true), original: await read(input.original), updated: await read(input.updated) };
}

/** The request for three files. */
export async function prepareFiles(input: FilesInput) {
  const d = await documents(input);
  return { request: matchRequest(d.page, d.original, d.updated, {}, input.page.name), ...d };
}

/** The updated page from three files and an answer. */
export async function applyToFiles(input: FilesInput, answer: unknown, options: { min?: number } = {}) {
  const d = await documents(input);
  const request = matchRequest(d.page, d.original, d.updated, {}, input.page.name);
  const { suggestions, errors } = request ? readMatchAnswer(request, d.page, answer) : { suggestions: [] as MatchSuggestion[], errors: ['Nothing to place: every change was found'] };
  const kept = suggestions.filter((s) => (s.confidence ?? 1) >= (options.min ?? 0.5));
  const pins = kept.map((s) => ({
    original: s.original,
    target: s.target.kind === 'code' ? { kind: 'code' as const, text: s.target.text, occurrence: s.target.occurrence } : { kind: 'range' as const, start: s.target.start, end: s.target.end },
    label: `Suggested by Claude: ${s.reason}`,
    ...(s.replacement !== undefined && { replacement: s.replacement }),
  }));
  const r = updateFromVersion(d.page, d.original, d.updated, { pins });
  return { html: serialize(r.document, { fullDocument: true, inlineAssets: true }), accepted: kept, skipped: suggestions.length - kept.length, errors, report: r.changes };
}

// ---- command line ----

function args(argv: string[]) {
  const flags: Record<string, string | true> = {};
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--') && a !== '--no-code') {
        flags[a.slice(2)] = next;
        i++;
      } else flags[a.slice(2)] = true;
    } else rest.push(a);
  }
  return { flags, rest };
}

const file = (path: string) => ({ name: basename(path), data: /\.(html?|json|txt)$/i.test(path) ? readFileSync(path, 'utf8') : new Uint8Array(readFileSync(path)) });

function printReport(report: UpdateChange[]) {
  const by = new Map<string, number>();
  for (const c of report) by.set(c.status, (by.get(c.status) ?? 0) + 1);
  console.log(`Changes: ${[...by].map(([s, n]) => `${n} ${s}`).join(', ') || 'none'}`);
  for (const c of report.filter((x) => x.status !== 'applied' && x.status !== 'skipped')) console.log(`  · ${c.status}: “${(c.old ?? c.new ?? '').slice(0, 60)}” — ${c.message}`);
}

async function main() {
  const [command, ...argv] = process.argv.slice(2);
  const { flags, rest } = args(argv);
  const filesMode = typeof flags.page === 'string';
  const fail = (message: string) => {
    console.error(message);
    process.exit(1);
  };
  if (command !== 'prepare' && command !== 'apply') {
    return fail('Usage: npm run matches -- prepare <project.node-cms.json> | apply <project.node-cms.json> <answer.json>  (or --page --original --updated instead of a project)');
  }
  const min = typeof flags.min === 'string' ? Number(flags.min) : undefined;
  if (filesMode) {
    if (typeof flags.original !== 'string' || typeof flags.updated !== 'string') return fail('Give --page, --original and --updated');
    const input: FilesInput = { page: file(flags.page as string), original: file(flags.original), updated: file(flags.updated), keepCode: flags['no-code'] !== true, ...(typeof flags.slides === 'string' && { slides: flags.slides }) };
    if (command === 'prepare') {
      const { request } = await prepareFiles(input);
      if (!request) return console.log('Every change was found: nothing to ask Claude.');
      const out = typeof flags.out === 'string' ? flags.out : join(dirname(flags.page as string), `${basename(flags.page as string).replace(/\.[^.]+$/, '')}.matches-request.json`);
      writeFileSync(out, JSON.stringify(request, null, 1));
      return console.log(`Wrote ${out}: ${request.changes.length} changes to place, ${request.page.blocks.length} page blocks, ${request.page.code.length} script strings.`);
    }
    const answerPath = rest[0];
    if (!answerPath) return fail('Give the answer file');
    const r = await applyToFiles(input, JSON.parse(readFileSync(answerPath, 'utf8')), { min });
    const out = typeof flags.out === 'string' ? flags.out : (flags.page as string).replace(/(\.[^.]+)?$/, '.updated.html');
    writeFileSync(out, r.html);
    console.log(`Accepted ${r.accepted.length} pairs${r.skipped ? `, left out ${r.skipped} below ${min ?? 0.5}` : ''}. Wrote ${out}.`);
    r.errors.forEach((e) => console.log(`  ! ${e}`));
    return printReport(r.report);
  }
  const projectPath = rest[0];
  if (!projectPath) return fail('Give the project file');
  const text = readFileSync(projectPath, 'utf8');
  const nodeId = typeof flags.node === 'string' ? flags.node : undefined;
  if (command === 'prepare') {
    const run = await prepareProject(text, nodeId);
    if (run.error) return fail(run.error);
    if (!run.request) return console.log('Every change was found (or decided): nothing to ask Claude.');
    const out = typeof flags.out === 'string' ? flags.out : projectPath.replace(/(\.node-cms)?\.json$/, '.matches-request.json');
    writeFileSync(out, JSON.stringify(run.request, null, 1));
    return console.log(`Wrote ${out}: ${run.request.changes.length} changes to place (node “${run.nodeId}”), ${run.request.page.blocks.length} page blocks, ${run.request.page.code.length} script strings.`);
  }
  const answerPath = rest[1];
  if (!answerPath) return fail('Give the answer file');
  const r = await applyToProject(text, JSON.parse(readFileSync(answerPath, 'utf8')), { nodeId, min });
  if (r.error) return fail(r.error);
  const out = typeof flags.out === 'string' ? flags.out : projectPath;
  writeFileSync(out, r.text!);
  console.log(`Accepted ${r.accepted!.length} pairs${r.skipped ? `, left out ${r.skipped} below ${min ?? 0.5}` : ''}. Wrote ${out}: open it in the app to check them (Picked text Selectors under the node).`);
  r.errors!.forEach((e) => console.log(`  ! ${e}`));
  printReport(r.report!);
}

if (process.argv[1] && /update-matches\.ts$/.test(process.argv[1])) void main();
