// Project files: the graph, its files and the snippet library as one JSON document.
// Used for autosave (localStorage) and for "Save project file" / "Open project".
import {
  edgeError, ENGINE_VERSION, mergeLibrary, NOTE_COLORS, nodeRegistry, type CanvasNote, type NoteColor, storeFile, type Graph, type NodeGroup, type NodeRegistry, type Snippet, type SnippetLibrary, type StoredFile, validateSnippet,
} from '../engine';
import { seedLibrary } from '../snippets/seed';

export const PROJECT_FORMAT = 'node-cms-project';
export const PROJECT_VERSION = 1;

interface SavedFile {
  id: string;
  name: string;
  encoding: 'text' | 'base64';
  data: string;
}

export interface ProjectFile {
  format: typeof PROJECT_FORMAT;
  version: number;
  savedAt: string;
  /** The engine version that saved it (`ENGINE_VERSION`). */
  engineVersion?: string;
  graph: Graph;
  files: SavedFile[];
  library: SnippetLibrary;
}

export interface Project {
  graph: Graph;
  files: Record<string, StoredFile>;
  library: SnippetLibrary;
}

export function toProjectFile(project: Project, savedAt = new Date()): ProjectFile {
  // Only files that a node still uses.
  const used = new Set(project.graph.nodes.flatMap((n) => [...fileIdsIn(n.config), ...fileIdsIn(n.variants)]));
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    savedAt: savedAt.toISOString(),
    engineVersion: ENGINE_VERSION,
    graph: project.graph,
    files: Object.values(project.files)
      .filter((f) => used.has(f.id))
      .map((f) =>
        typeof f.data === 'string'
          ? { id: f.id, name: f.name, encoding: 'text', data: f.data }
          : { id: f.id, name: f.name, encoding: 'base64', data: toBase64(f.data instanceof ArrayBuffer ? new Uint8Array(f.data) : f.data) },
      ),
    library: project.library,
  };
}

/** Every `fileId` in a node's settings, however deep (Document Source: `fileId`; Insert: `content.fileId`). */
function fileIdsIn(value: unknown): string[] {
  if (!value || typeof value !== 'object') return [];
  if (Array.isArray(value)) return value.flatMap(fileIdsIn);
  return Object.entries(value).flatMap(([k, v]) => (k === 'fileId' && typeof v === 'string' ? [v] : fileIdsIn(v)));
}

export const projectToJson = (project: Project) => JSON.stringify(toProjectFile(project), null, 1);

export interface ParsedProject {
  project: Project;
  /** Parts that were dropped because they were broken. */
  warnings: string[];
}

/** Read a project file. Throws with a readable message when it is not one; drops broken parts with a warning. */
export function parseProject(text: string, registry: NodeRegistry = nodeRegistry): ParsedProject {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('This is not a project file (it is not valid JSON)');
  }
  const p = raw as Partial<ProjectFile>;
  if (!p || typeof p !== 'object' || p.format !== PROJECT_FORMAT) throw new Error('This is not a Node CMS project file');
  if (typeof p.version !== 'number' || p.version > PROJECT_VERSION) {
    throw new Error(`This project was saved by a newer version of the app (format ${String(p.version)})`);
  }
  const warnings: string[] = [];
  if (typeof p.engineVersion === 'string' && newerThan(p.engineVersion, ENGINE_VERSION)) {
    warnings.push(
      `This project was made with a newer version of the app (${p.engineVersion}; this page runs ${ENGINE_VERSION}), so parts of it may not work. Reload the page to get the latest version, then open the project again`,
    );
  }

  const files: Record<string, StoredFile> = {};
  for (const f of Array.isArray(p.files) ? p.files : []) {
    try {
      if (typeof f.id !== 'string' || typeof f.name !== 'string' || typeof f.data !== 'string') throw new Error('incomplete');
      files[f.id] = storeFile(f.name, f.encoding === 'base64' ? fromBase64(f.data) : f.data, f.id);
    } catch {
      warnings.push(`A file (${typeof f?.name === 'string' ? f.name : 'unnamed'}) could not be read and was left out`);
    }
  }

  const rawNodes = Array.isArray(p.graph?.nodes) ? p.graph.nodes : [];
  const rawEdges = Array.isArray(p.graph?.edges) ? p.graph.edges : [];
  upgradeInsertNodes(rawNodes, rawEdges, warnings);
  upgradeToInsert(rawNodes, rawEdges);
  const nodes = rawNodes.filter((n) => {
    const ok = n && typeof n.id === 'string' && typeof n.type === 'string' && registry[n.type];
    if (!ok) {
      warnings.push(
        n?.type === 'combinator'
          ? `The Combinator node "${String(n.name ?? n.id)}" was left out: Combinators are no longer available (an Output combines several documents)`
          : `A node of unknown type "${String(n?.type)}" was left out`,
      );
    }
    return ok;
  });
  // A name must be text; anything else is dropped.
  for (const n of nodes) if (n.name !== undefined && typeof n.name !== 'string') delete n.name;
  // Settings for page variants: name → an object of settings; anything else is dropped.
  for (const n of nodes) {
    if (n.variants === undefined) continue;
    const ok = n.variants && typeof n.variants === 'object' && !Array.isArray(n.variants) &&
      Object.values(n.variants).every((v) => v && typeof v === 'object' && !Array.isArray(v));
    if (!ok || !Object.keys(n.variants).length) {
      if (!ok) warnings.push(`The page variant settings of "${String(n.name ?? n.id)}" could not be read and were left out`);
      delete n.variants;
    }
  }
  const ids = new Set<string>();
  const unique = nodes.filter((n) => (ids.has(n.id) ? (warnings.push(`A second node "${n.id}" was left out`), false) : ids.add(n.id)));
  const graph: Graph = { nodes: unique, edges: [] };
  for (const e of rawEdges) {
    // Connectors used to take only a result, on an input called "result"; it is now "input" and takes anything.
    if (e && e.targetPort === 'result' && unique.find((n) => n.id === e.target)?.type === 'connector') e.targetPort = 'input';
    // An Object's second input was "selection" (selections only); it is now "content" and takes anything.
    if (e && e.targetPort === 'selection' && unique.find((n) => n.id === e.target)?.type === 'object') e.targetPort = 'content';
    const error = e && typeof e.id === 'string' ? edgeError(graph, e, registry) : 'incomplete connection';
    if (error) warnings.push(`A connection was left out: ${error}`);
    else graph.edges.push(e);
  }

  const groups = readGroups(p.graph?.groups, ids, warnings);
  if (groups.length) graph.groups = groups;
  const notes = readNotes(p.graph?.notes, warnings);
  if (notes.length) graph.notes = notes;

  let library: SnippetLibrary = seedLibrary();
  if (p.library && typeof p.library === 'object') {
    library = {};
    for (const [id, versions] of Object.entries(p.library)) {
      const valid = (Array.isArray(versions) ? versions : []).filter(isSnippet);
      if (valid.length) library[id] = valid;
      else warnings.push(`The snippet "${id}" could not be read and was left out`);
    }
  }

  return { project: { graph, files, library }, warnings };
}

/**
 * The snippets in a shared library file: a library (snippet id → versions), a project file's library, or one
 * snippet or a list of snippets. Snippets that cannot be read are left out with a warning.
 */
export function readLibraryFile(text: string): { library: SnippetLibrary; warnings: string[] } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('This is not a snippet library: it is not JSON');
  }
  const p = data as { format?: string; library?: unknown };
  let raw: unknown = p && typeof p === 'object' && p.format === 'node-cms-project' ? p.library : data;
  if (isSnippet(raw)) raw = [raw];
  if (Array.isArray(raw)) {
    const byId: Record<string, unknown[]> = {};
    for (const s of raw) (byId[(s as Snippet)?.id ?? ''] ??= []).push(s);
    raw = byId;
  }
  if (!raw || typeof raw !== 'object') throw new Error('This is not a snippet library');
  const library: SnippetLibrary = {};
  const warnings: string[] = [];
  for (const [id, versions] of Object.entries(raw as Record<string, unknown>)) {
    const valid = (Array.isArray(versions) ? versions : []).filter((v): v is Snippet => isSnippet(v) && v.id === id);
    const errors = valid.flatMap((v) => validateSnippet(v));
    if (valid.length && !errors.length) library[id] = valid;
    else warnings.push(`The snippet "${id || '(no id)'}" could not be read and was left out`);
  }
  if (!Object.keys(library).length) throw new Error(warnings.length ? `No snippets could be read. ${warnings.join('. ')}` : 'There are no snippets in this file');
  return { library, warnings };
}

/**
 * Add the snippets of a shared library file to `library` (see `mergeLibrary`). Returns the new library and a
 * message saying what changed; throws when the file holds no snippets.
 */
export function loadLibraryFile(library: SnippetLibrary, text: string, from: string): { library: SnippetLibrary; message: string; changed: boolean } {
  const read = readLibraryFile(text);
  const merge = mergeLibrary(library, read.library);
  const parts: string[] = [];
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  if (merge.added.length) parts.push(`${count(merge.added.length, 'new snippet', 'new snippets')} (${merge.added.map((id) => latestName(merge.library, id)).join(', ')})`);
  if (merge.updated.length) parts.push(`${count(merge.updated.length, 'new version', 'new versions')} (${merge.updated.join(', ')})`);
  const changed = merge.added.length + merge.updated.length > 0;
  let message = changed ? `Snippets from ${from}: ${parts.join(' and ')}.` : `Snippets from ${from}: the library already has all of them.`;
  if (merge.conflicts.length) {
    message += ` The library already has ${merge.conflicts.join(', ')} with other content; its own ${merge.conflicts.length === 1 ? 'was' : 'were'} kept.`;
  }
  if (read.warnings.length) message += ` ${read.warnings.join('. ')}.`;
  return { library: merge.library, message, changed };
}

function latestName(library: SnippetLibrary, id: string): string {
  const versions = library[id];
  return versions[versions.length - 1].name;
}

function isSnippet(s: unknown): s is Snippet {
  const x = s as Snippet;
  return !!x && typeof x.id === 'string' && typeof x.name === 'string' && typeof x.version === 'number' &&
    typeof x.template === 'string' && typeof x.mode === 'string' && Array.isArray(x.params);
}

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

export function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Insert nodes (before Object nodes) held their content and where it goes. Now a Selector gives the place (its
 * Point output) and an Object holds the content: each Insert becomes a Selector (with the old place) feeding an
 * Object with the same id, so connections out of it stay as they were.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function upgradeInsertNodes(nodes: any[], edges: any[], warnings: string[]) {
  const taken = new Set(nodes.map((n) => n?.id));
  let upgraded = 0;
  for (const n of [...nodes]) {
    if (n?.type !== 'insert' || typeof n.id !== 'string') continue;
    const where = n.config?.where ?? { mode: 'point' };
    let id = `${n.id}-point`;
    for (let i = 2; taken.has(id); i++) id = `${n.id}-point-${i}`;
    taken.add(id);
    const selectorConfig =
      where.mode === 'selector' && where.selector ? { ...where.selector, place: where.place ?? 'after' } : { mode: 'point', ...(where.point ? { point: where.point } : {}) };
    const position = n.position ? { x: n.position.x - 260, y: n.position.y + 140 } : undefined;
    nodes.splice(nodes.indexOf(n), 0, { id, type: 'selector', name: n.name ? `${n.name} (point)` : undefined, config: selectorConfig, ...(position && { position }) });
    n.type = 'object';
    n.config = { content: n.config?.content ?? { kind: 'imageUrl', url: '', alt: '' } };
    for (const e of edges) {
      if (e?.target === n.id && e.targetPort === 'document') e.target = id;
    }
    edges.push({ id: `${id}-to-${n.id}`, source: id, sourcePort: 'point', target: n.id, targetPort: 'where' });
    upgraded++;
  }
  for (const n of nodes) if (n && n.name === undefined) delete n.name;
  // Only `true` means highlighted; anything else is left out.
  for (const n of nodes) if (n && n.highlighted !== true) delete n.highlighted;
  if (upgraded) {
    warnings.push(
      `${upgraded} Insert node${upgraded === 1 ? ' is' : 's are'} now ${upgraded === 1 ? 'an Object node' : 'Object nodes'}: where ${upgraded === 1 ? 'it goes' : 'they go'} is set by a new Selector (its Point output)`,
    );
  }
}

/**
 * Object, Replace and Position nodes are one node now (type "object", shown as Insert): its input "where" takes a
 * Point, a Selection or a document. Replace nodes become ones that replace (place "replace" / "inside"), Position
 * nodes ones with a picked point; ids, names and connections stay, so nothing else changes.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function upgradeToInsert(nodes: any[], edges: any[]) {
  const port: Record<string, string> = { object: 'point', replace: 'selection', position: 'document' };
  const kinds = new Map<string, string>();
  for (const n of nodes) {
    if (!n || typeof n !== 'object' || !(n.type in port)) continue;
    kinds.set(n.id, n.type);
    const c = n.config && typeof n.config === 'object' ? n.config : {};
    if (n.type === 'replace') {
      const { target, pairs, ...options } = c;
      n.config = { content: { kind: 'selection', ...options }, place: target === 'inside' ? 'inside' : 'replace', ...(pairs && { pairs: true }) };
    } else if (n.type === 'position') {
      const { point, ...options } = c;
      n.config = { content: { kind: 'selection', ...options }, ...(point && { point }) };
    }
    n.type = 'object';
  }
  for (const e of edges) {
    const kind = e && kinds.get(e.target);
    if (kind && e.targetPort === port[kind]) e.targetPort = 'where';
  }
}

/** Canvas notes from a project file: broken ones are left out with a warning; unknown colours are dropped. */
function readNotes(raw: unknown, warnings: string[]): CanvasNote[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    warnings.push('The notes could not be read and were left out');
    return [];
  }
  const notes: CanvasNote[] = [];
  for (const n of raw as Partial<CanvasNote>[]) {
    const p = n?.position;
    if (!n || typeof n.id !== 'string' || typeof n.text !== 'string' || !p || typeof p.x !== 'number' || typeof p.y !== 'number' || notes.some((x) => x.id === n.id)) {
      warnings.push('A note could not be read and was left out');
      continue;
    }
    notes.push({
      id: n.id,
      text: n.text,
      position: { x: p.x, y: p.y },
      ...(typeof n.width === 'number' && n.width > 0 && { width: n.width }),
      ...(NOTE_COLORS.includes(n.color as NoteColor) && { color: n.color }),
    });
  }
  return notes;
}

/** Groups from a project file: unknown nodes leave them, a node in two groups stays in the first, empty ones go. */
function readGroups(raw: unknown, nodeIds: Set<string>, warnings: string[]): NodeGroup[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    warnings.push('The groups could not be read and were left out');
    return [];
  }
  const groups: NodeGroup[] = [];
  const taken = new Set<string>();
  for (const g of raw as Partial<NodeGroup>[]) {
    if (!g || typeof g.id !== 'string' || !Array.isArray(g.nodeIds) || groups.some((x) => x.id === g.id)) {
      warnings.push('A group could not be read and was left out');
      continue;
    }
    const name = typeof g.name === 'string' ? g.name : g.id;
    const members: string[] = [];
    for (const id of g.nodeIds) {
      if (typeof id !== 'string' || !nodeIds.has(id) || members.includes(id)) continue;
      if (taken.has(id)) {
        warnings.push(`The node "${id}" was in two groups; it stays in the first`);
        continue;
      }
      members.push(id);
      taken.add(id);
    }
    if (!members.length) {
      warnings.push(`The group "${name}" has no nodes left and was left out`);
      continue;
    }
    groups.push({
      id: g.id,
      name,
      nodeIds: members,
      ...(typeof g.color === 'string' && /^#[0-9a-f]{6}$/i.test(g.color) && { color: g.color }),
      ...(g.collapsed === true && { collapsed: true }),
    });
  }
  return groups;
}

/** Whether version a (e.g. "0.6.0") is newer than b. */
export function newerThan(a: string, b: string): boolean {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0;
  }
  return false;
}
