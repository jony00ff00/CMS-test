// Talks to a language model on the person's own computer (or any server) through the OpenAI-compatible chat API
// that Ollama, LM Studio, llama.cpp's server, vLLM and Jan all offer. Nothing is sent anywhere else.
import type { Graph, NodeRegistry, NodeResult, SnippetLibrary, StoredFile } from '../engine';
import { blockingMessages, checkPlan, type PlanCheck } from './check';
import { buildInventory, CHARS_PER_TOKEN, describeInventory } from './inventory';
import { parsePlan, planGraph, type AssistantPlan, type PlannedGraph } from './plan';
import { repairMessage, requestMessage, systemPrompt, type ChatMessage } from './prompt';
import { checkRequest, projectIssues, type RequestFinding } from './request';

export interface AssistantSettings {
  /** The API's base address, e.g. http://localhost:11434/v1 (Ollama) or http://localhost:1234/v1 (LM Studio). */
  baseUrl: string;
  model: string;
  /** Only for servers that ask for one. */
  apiKey?: string;
  /** How many tokens the model can take (default 32k): the documents' text is cut to fit. */
  contextTokens?: number;
  /** Servers not on this computer that the person agreed to send the project's contents to. */
  allowedRemote?: string[];
}

export const DEFAULT_SETTINGS: AssistantSettings = { baseUrl: 'http://localhost:11434/v1', model: '' };

/** Known local servers, for the settings' quick choices. */
export const LOCAL_SERVERS = [
  { name: 'Ollama', baseUrl: 'http://localhost:11434/v1' },
  { name: 'LM Studio', baseUrl: 'http://localhost:1234/v1' },
  { name: 'llama.cpp', baseUrl: 'http://localhost:8080/v1' },
];

type Fetch = typeof fetch;

const endpoint = (s: AssistantSettings, path: string) => `${s.baseUrl.trim().replace(/\/+$/, '')}${path}`;
const headers = (s: AssistantSettings) => ({ 'Content-Type': 'application/json', ...(s.apiKey?.trim() && { Authorization: `Bearer ${s.apiKey.trim()}` }) });

/** Why a request failed, in words the person can act on. */
export function connectionHelp(s: AssistantSettings, error: unknown): string {
  if ((error as Error)?.name === 'AbortError') return 'Stopped';
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof TypeError || /fetch|network/i.test(message)) {
    return `Could not reach ${s.baseUrl}. Check that the server is running, and that it allows requests from this page (Ollama: set OLLAMA_ORIGINS to include ${pageOrigin()}; LM Studio: turn on CORS in the server settings).`;
  }
  return message;
}

const pageOrigin = () => (typeof location === 'undefined' ? 'this page’s address' : location.origin);

/** The models the server has (OpenAI-style GET /models). */
export async function listModels(s: AssistantSettings, opts: { fetch?: Fetch; signal?: AbortSignal } = {}): Promise<string[]> {
  const res = await (opts.fetch ?? fetch)(endpoint(s, '/models'), { headers: headers(s), signal: opts.signal });
  if (!res.ok) throw new Error(`The server answered ${res.status} ${res.statusText} for its list of models`);
  const data = (await res.json()) as { data?: { id: string }[]; models?: { name?: string; model?: string }[] };
  const ids = data.data?.map((m) => m.id) ?? data.models?.map((m) => m.name ?? m.model ?? '') ?? [];
  return ids.filter(Boolean).sort();
}

/** One chat completion. Asks for JSON; servers that do not take that option are asked again without it. */
export async function chat(s: AssistantSettings, messages: ChatMessage[], opts: { fetch?: Fetch; signal?: AbortSignal } = {}): Promise<string> {
  if (!s.model.trim()) throw new Error('Choose a model in the assistant\'s settings');
  const send = (json: boolean) =>
    (opts.fetch ?? fetch)(endpoint(s, '/chat/completions'), {
      method: 'POST',
      headers: headers(s),
      signal: opts.signal,
      body: JSON.stringify({ model: s.model.trim(), messages, temperature: 0.2, stream: false, ...(json && { response_format: { type: 'json_object' } }) }),
    });
  let res = await send(true);
  if (res.status === 400 || res.status === 422) res = await send(false);
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`The server answered ${res.status} ${res.statusText}${detail ? `: ${detail.slice(0, 300)}` : ''}`);
  }
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new Error('The server\'s answer had no message in it');
  // Reasoning models put their thinking first.
  return content.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}

export interface AssistantContext {
  registry: NodeRegistry;
  graph: Graph;
  files: Record<string, StoredFile>;
  library: SnippetLibrary;
  selectedId?: string;
  /** The editor's latest node results (the nodes' own settings): documents as their nodes read them, node status. */
  results?: Record<string, NodeResult>;
  /** How many tokens the model can take (default 32k): the documents' text is cut to fit. */
  contextTokens?: number;
  /** Run every plan before offering it (default true). */
  check?: boolean;
}

export const DEFAULT_CONTEXT_TOKENS = 32_000;
/** Kept free for the model's answer and the conversation. */
const RESERVED_TOKENS = 3_000;

export interface AssistantTurn {
  /** The request and the answers, to send again with the next request (so "now add …" works). */
  history: ChatMessage[];
  plan: AssistantPlan;
  planned: PlannedGraph;
  /** The run before it is offered (absent for answers with no operations, or with `check: false`). */
  check?: PlanCheck;
  /** How many answers it took (more than one when the first had steps that could not be done). */
  attempts: number;
  /** What the request names that the project does not have. */
  requestFindings: RequestFinding[];
  /** Problems already in the project, as the model was told. */
  issues: string[];
  /** What the model was told about the files (for "Show what the assistant sees"). */
  contents: string;
}

/** What the model is told about the project's files: the inventory, cut to the context it has. */
export async function describeProject(ctx: AssistantContext, request = '', history: ChatMessage[] = []) {
  const inventory = await buildInventory(ctx.graph, ctx.files, ctx.results);
  const issues = projectIssues(inventory);
  const requestFindings = checkRequest(request, inventory);
  const base = systemPrompt(ctx.registry, ctx.graph, ctx.files, ctx.library, ctx.selectedId, { contents: describeInventory(inventory, { textBudget: 0 }), issues });
  const used = base.length + request.length + history.reduce((n, m) => n + m.content.length, 0);
  const total = (ctx.contextTokens ?? DEFAULT_CONTEXT_TOKENS) - RESERVED_TOKENS;
  const textBudget = Math.max(1_500, Math.floor(total * CHARS_PER_TOKEN - used));
  const contents = describeInventory(inventory, { textBudget });
  return { inventory, issues, requestFindings, contents };
}

/**
 * Sends the request with the project as it is now (its nodes and what its files hold). Every plan is run before it
 * is offered (see check.ts); when steps cannot be done or the run finds something wrong, the reasons go back to the
 * model (up to `tries` answers, fewer when the same reasons come back). The graph itself is not changed here.
 */
export async function askAssistant(
  settings: AssistantSettings, request: string, history: ChatMessage[], ctx: AssistantContext,
  opts: { fetch?: Fetch; signal?: AbortSignal; tries?: number } = {},
): Promise<AssistantTurn> {
  const recent = history.slice(-8);
  const { issues, requestFindings, contents } = await describeProject(ctx, request, recent);
  const system: ChatMessage = { role: 'system', content: systemPrompt(ctx.registry, ctx.graph, ctx.files, ctx.library, ctx.selectedId, { contents, issues }) };
  // Earlier turns without their system message (the project may have changed since: the new one describes it).
  const turn: ChatMessage[] = [...recent, { role: 'user', content: requestMessage(request, requestFindings) }];
  const tries = opts.tries ?? 3;
  let last: { plan: AssistantPlan; planned: PlannedGraph; check?: PlanCheck; answer: string } | undefined;
  // What the next request sees: the requests and the last answer to each, not the corrections in between.
  const done = (l: NonNullable<typeof last>, attempts: number): AssistantTurn => ({
    history: [...history, { role: 'user', content: request }, { role: 'assistant', content: l.answer }],
    plan: l.plan,
    planned: l.planned,
    ...(l.check && { check: l.check }),
    attempts,
    requestFindings,
    issues,
    contents,
  });
  let lastError = '';
  let previous = '';
  for (let attempt = 1; attempt <= tries; attempt++) {
    const answer = await chat(settings, [system, ...turn], opts);
    turn.push({ role: 'assistant', content: answer });
    const plan = parsePlan(answer);
    if ('error' in plan) {
      lastError = plan.error;
      turn.push({ role: 'user', content: repairMessage([plan.error]) });
      continue;
    }
    const planned = planGraph(ctx.graph, plan, ctx);
    const check = plan.operations.length && ctx.check !== false ? await checkPlan(ctx.graph, planned, { registry: ctx.registry, files: ctx.files }) : undefined;
    last = { plan, planned, check, answer };
    const reasons = check ? blockingMessages(check) : planned.errors;
    if (!reasons.length) return done(last, attempt);
    // The same reasons again: the model is not getting closer, stop asking.
    const key = reasons.join('\n');
    if (key === previous) return done(last, attempt);
    previous = key;
    if (attempt < tries) turn.push({ role: 'user', content: repairMessage(reasons) });
  }
  if (last) return done(last, tries);
  throw new Error(`The model's answer could not be read: ${lastError}`);
}

/** Whether the server is on this computer (anything else gets the project's contents only after the person agrees). */
export function isLocalAddress(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl.trim()).hostname.replace(/^\[|\]$/g, '');
    return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127\./.test(host) || host === '0.0.0.0';
  } catch {
    return false;
  }
}
