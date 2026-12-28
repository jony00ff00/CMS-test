// Ask Claude (through the Claude API, from the browser) to place an update's leftover changes. The SDK is loaded only
// here, on demand. The user's own API key is sent straight to the API; it is kept in this browser only.
import { ANSWER_FORMAT, ANSWER_SCHEMA, requestMessage, type MatchAnswer, type MatchRequest } from '../../engine';

export const CLAUDE_MODEL = 'claude-opus-5-6';
export const KEY_STORAGE = 'node-cms:anthropic-key';

export function savedKey(): string {
  try {
    return globalThis.localStorage?.getItem(KEY_STORAGE) ?? '';
  } catch {
    return '';
  }
}

export function saveKey(key: string) {
  try {
    if (key) globalThis.localStorage?.setItem(KEY_STORAGE, key);
    else globalThis.localStorage?.removeItem(KEY_STORAGE);
  } catch {
    // storage blocked: the key is used for this page only
  }
}

/** Claude's answer to a request (the pairs still have to be checked with `readMatchAnswer`). */
export async function askClaude(request: MatchRequest, apiKey: string, signal?: AbortSignal): Promise<MatchAnswer> {
  const [{ default: Anthropic }, { betaJSONSchemaOutputFormat }] = await Promise.all([import('@anthropic-ai/sdk'), import('@anthropic-ai/sdk/helpers/beta/json-schema')]);
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  const response = await client.beta.messages.parse(
    {
      model: CLAUDE_MODEL,
      max_tokens: 16000,
      // When a request is declined, the API retries it on another model by itself.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium', format: betaJSONSchemaOutputFormat(ANSWER_SCHEMA) },
      system: request.instructions,
      messages: [{ role: 'user', content: requestMessage(request) }],
    },
    { signal },
  );
  if (response.stop_reason === 'refusal') throw new Error('Claude declined this request');
  if (response.stop_reason === 'max_tokens') throw new Error('Claude’s answer was cut off: try again with fewer changes');
  if (response.stop_reason === 'schema_enforcement_failed' || !response.parsed_output) throw new Error('Claude’s answer could not be read: try again');
  const parsed = response.parsed_output as { matches: MatchAnswer['matches'] };
  return { format: ANSWER_FORMAT, version: 1, request: request.id, matches: parsed.matches };
}
