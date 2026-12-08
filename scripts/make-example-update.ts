// Generates the "Update a page" example: a page someone made by hand from a deck (its own markup, extra text and a
// script), the deck, and the deck's edited version. One "Update from new version" node makes the same changes in the
// page, then a strict Output. Run with `npm run example:update`. Writes examples/update/*.pptx, examples/update/page.html
// and examples/update-from-deck.node-cms.json.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeRegistry, storeFile, type CanvasNote, type Graph, type GraphEdge, type GraphNode, type OutputConfig } from '../src/engine';
import { UPDATE_DECK_ORIGINAL, UPDATE_DECK_UPDATED, updatePageHtml } from '../src/samples';
import { seedLibrary } from '../src/snippets/seed';
import { toProjectFile } from '../src/store/project';
import { updateDeck } from './update-deck';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'examples');
const media = join(dir, 'update');
export const PAGE_FILE = join(media, 'garden-club-page.html');
export const ORIGINAL_FILE = join(media, 'garden-club-march.pptx');
export const UPDATED_FILE = join(media, 'garden-club-april.pptx');
export const PROJECT_FILE = join(dir, 'update-from-deck.node-cms.json');

export function updateGraph(pageId: string, originalId: string, updatedId: string): Graph {
  const nodes: GraphNode[] = [
    { id: 'page', type: 'documentSource', name: 'Page made by hand', config: { fileId: pageId, html: { keepCode: true } }, position: { x: 40, y: 60 } },
    { id: 'original', type: 'documentSource', name: 'Deck (March)', config: { fileId: originalId }, position: { x: 40, y: 260 } },
    { id: 'updated', type: 'documentSource', name: 'Deck (April)', config: { fileId: updatedId }, position: { x: 40, y: 460 } },
    { id: 'update', type: 'update', name: 'Update the page', config: {}, position: { x: 380, y: 240 } },
    { id: 'result', type: 'output', name: 'Updated page', config: { ...(nodeRegistry.output.defaultConfig() as OutputConfig), strict: true }, position: { x: 720, y: 240 } },
  ];
  const edges: GraphEdge[] = [
    { id: 'e-page', source: 'page', sourcePort: 'document', target: 'update', targetPort: 'page' },
    { id: 'e-original', source: 'original', sourcePort: 'document', target: 'update', targetPort: 'original' },
    { id: 'e-updated', source: 'updated', sourcePort: 'document', target: 'update', targetPort: 'updated' },
    { id: 'e-result', source: 'update', sourcePort: 'document', target: 'result', targetPort: 'document' },
  ];
  const notes: CanvasNote[] = [
    {
      id: 'note-1',
      text: 'The page was made by hand from the March deck. The April deck changed some words, a bullet, a slide (removed) and added one. "Update the page" makes those changes in the page and keeps the rest. One line is worded differently in the page: choose Skip or Apply anyway in its list.',
      position: { x: 380, y: 30 },
      width: 320,
    },
  ];
  return { nodes, edges, notes };
}

export function buildUpdateExample() {
  const page = storeFile('garden-club-page.html', readFileSync(PAGE_FILE, 'utf8'), 'update-page');
  const original = storeFile('garden-club-march.pptx', new Uint8Array(readFileSync(ORIGINAL_FILE)), 'update-original');
  const updated = storeFile('garden-club-april.pptx', new Uint8Array(readFileSync(UPDATED_FILE)), 'update-updated');
  const files = Object.fromEntries([page, original, updated].map((f) => [f.id, f]));
  return toProjectFile({ graph: updateGraph(page.id, original.id, updated.id), files, library: seedLibrary() }, new Date('2026-12-08T00:00:00Z'));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  mkdirSync(media, { recursive: true });
  writeFileSync(PAGE_FILE, updatePageHtml());
  writeFileSync(ORIGINAL_FILE, await updateDeck(UPDATE_DECK_ORIGINAL));
  writeFileSync(UPDATED_FILE, await updateDeck(UPDATE_DECK_UPDATED));
  writeFileSync(PROJECT_FILE, `${JSON.stringify(buildUpdateExample(), null, 2)}\n`);
  console.log('wrote examples/update/* and examples/update-from-deck.node-cms.json');
}
