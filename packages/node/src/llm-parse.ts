import type { LlmCall } from '@apiprofiler/core';

/** What the URL of a request says of a call to a language model. */
export interface LlmTarget {
  readonly api: LlmCall['api'];
  readonly provider: string;
  readonly operation: string;
  /** The model, when the URL names it (Gemini, Azure's deployments). */
  readonly model?: string;
  /** The URL asks for a stream (Gemini's `streamGenerateContent`). */
  readonly stream?: boolean;
  /** The URL alone is not enough (Ollama's `/api/chat`): the answer must have the API's shape. */
  readonly needsShape?: boolean;
}

/** Hosts of providers, by the end of their name. */
const PROVIDERS: readonly (readonly [RegExp, string])[] = [
  [/(?:^|\.)api\.openai\.com$/, 'openai'],
  [/(?:^|\.)openai\.azure\.com$|(?:^|\.)cognitiveservices\.azure\.com$/, 'azure-openai'],
  [/(?:^|\.)api\.anthropic\.com$/, 'anthropic'],
  [/(?:^|\.)generativelanguage\.googleapis\.com$/, 'gemini'],
  [/(?:^|\.)aiplatform\.googleapis\.com$/, 'vertex-ai'],
  [/(?:^|\.)api\.mistral\.ai$/, 'mistral'],
  [/(?:^|\.)api\.groq\.com$/, 'groq'],
  [/(?:^|\.)openrouter\.ai$/, 'openrouter'],
  [/(?:^|\.)api\.together\.(?:xyz|ai)$/, 'together'],
  [/(?:^|\.)api\.deepseek\.com$/, 'deepseek'],
  [/(?:^|\.)api\.x\.ai$/, 'xai'],
  [/(?:^|\.)api\.fireworks\.ai$/, 'fireworks'],
  [/(?:^|\.)api\.cohere\.(?:com|ai)$/, 'cohere'],
  [/(?:^|\.)api\.perplexity\.ai$/, 'perplexity'],
];

const OPENAI_PATH =
  /(?:^|\/)(?:v\d+|openai)\/(?:[^?]*?\/)??(chat\/completions|completions|embeddings|responses)$/;
const GEMINI_PATH =
  /\/models\/([^/:]+):(generateContent|streamGenerateContent|embedContent|batchEmbedContents)$/;
const OLLAMA_PATH = /^\/api\/(chat|generate|embed|embeddings)$/;
const AZURE_DEPLOYMENT = /\/deployments\/([^/]+)\//;

const OPERATIONS: Readonly<Record<string, string>> = {
  'chat/completions': 'chat',
  completions: 'completions',
  embeddings: 'embeddings',
  responses: 'responses',
  generateContent: 'generate',
  streamGenerateContent: 'generate',
  embedContent: 'embeddings',
  batchEmbedContents: 'embeddings',
  chat: 'chat',
  generate: 'generate',
  embed: 'embeddings',
};

/**
 * The call to a language model a request is, from its method, URL and headers; undefined when it
 * is not one. The known APIs are recognized on any host: a model served locally, or through a
 * proxy, is seen as well as the provider's.
 */
export function llmTarget(
  method: string,
  url: URL,
  header: (name: string) => string | undefined,
): LlmTarget | undefined {
  if (method.toUpperCase() !== 'POST') return undefined;
  const path = url.pathname;
  const host = url.host;
  const known = PROVIDERS.find(([pattern]) => pattern.test(url.hostname))?.[1];
  const local = url.port === '11434' || /ollama/i.test(url.hostname) ? 'ollama' : undefined;
  const provider = known ?? local ?? host;

  const gemini = GEMINI_PATH.exec(path);
  if (gemini !== null) {
    const [, model, method$] = gemini;
    return {
      api: 'gemini',
      provider: known ?? 'gemini',
      operation: OPERATIONS[method$ ?? ''] ?? 'generate',
      ...(model === undefined ? {} : { model: decodeURIComponent(model) }),
      stream: method$ === 'streamGenerateContent',
    };
  }
  if (/\/v1\/messages$/.test(path) && (known === 'anthropic' || header('anthropic-version'))) {
    return { api: 'anthropic', provider: known ?? provider, operation: 'messages' };
  }
  const openai = OPENAI_PATH.exec(path);
  if (openai !== null) {
    const deployment = AZURE_DEPLOYMENT.exec(path)?.[1];
    return {
      api: 'openai',
      provider,
      operation: OPERATIONS[openai[1] ?? ''] ?? 'chat',
      ...(deployment === undefined ? {} : { model: decodeURIComponent(deployment) }),
    };
  }
  const ollama = OLLAMA_PATH.exec(path);
  if (ollama !== null) {
    return {
      api: 'ollama',
      provider: local ?? provider,
      operation: OPERATIONS[ollama[1] ?? ''] ?? 'chat',
      ...(local === undefined ? { needsShape: true } : {}),
    };
  }
  return undefined;
}

/** What the request's body says: the model, a stream, how many messages. */
export interface LlmRequest {
  readonly model?: string;
  readonly stream?: boolean;
  readonly messages?: number;
}

export function describeLlmRequest(body: unknown): LlmRequest {
  if (typeof body !== 'object' || body === null) return {};
  const fields = body as Record<string, unknown>;
  const list = (value: unknown): number | undefined =>
    Array.isArray(value) ? value.length : undefined;
  const messages =
    list(fields['messages']) ??
    list(fields['contents']) ??
    list(fields['input']) ??
    (typeof fields['input'] === 'string' || typeof fields['prompt'] === 'string' ? 1 : undefined);
  return {
    ...(typeof fields['model'] === 'string' ? { model: fields['model'] } : {}),
    ...(typeof fields['stream'] === 'boolean' ? { stream: fields['stream'] } : {}),
    ...(messages === undefined ? {} : { messages }),
  };
}

/**
 * What the answer of a model says, merged from its body or from the events of its stream: the
 * last count of tokens wins, the text adds up, cut at `maxText` characters.
 */
export class LlmAnswer {
  model: string | undefined;
  inputTokens: number | undefined;
  outputTokens: number | undefined;
  cacheReadTokens: number | undefined;
  cacheWriteTokens: number | undefined;
  reasoningTokens: number | undefined;
  finishReason: string | undefined;
  error: string | undefined;
  readonly toolCalls: string[] = [];
  /** The answer had the shape of a known API. */
  recognized = false;
  #text = '';
  #textLength = 0;
  readonly #maxText: number;

  constructor(maxText: number) {
    this.#maxText = maxText;
  }

  get text(): string {
    return this.#text;
  }

  get truncated(): boolean {
    return this.#textLength > this.#text.length;
  }

  /** Merges one JSON value: a whole answer, or an event of a stream. */
  merge(value: unknown): void {
    if (Array.isArray(value)) {
      for (const item of value) this.merge(item);
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    const event = value as Record<string, unknown>;
    const type = typeof event['type'] === 'string' ? event['type'] : undefined;

    if (event['error'] !== undefined && event['error'] !== null) {
      const error = event['error'];
      this.error =
        typeof error === 'string'
          ? error
          : (string((error as Record<string, unknown>)['message']) ?? JSON.stringify(error));
      this.recognized = true;
      return;
    }
    // Anthropic's stream.
    if (type === 'message_start') {
      this.#anthropicMessage(object(event['message']));
      return;
    }
    if (type === 'content_block_start') {
      const block = object(event['content_block']);
      if (block?.['type'] === 'tool_use') this.#tool(block['name']);
      if (block?.['type'] === 'text') this.#addText(block['text']);
      return;
    }
    if (type === 'content_block_delta') {
      const delta = object(event['delta']);
      if (delta?.['type'] === 'text_delta') this.#addText(delta['text']);
      return;
    }
    if (type === 'message_delta') {
      this.recognized = true;
      this.finishReason = string(object(event['delta'])?.['stop_reason']) ?? this.finishReason;
      this.#anthropicUsage(object(event['usage']));
      return;
    }
    // OpenAI's responses API, streamed.
    if (type?.startsWith('response.')) {
      this.recognized = true;
      if (type === 'response.output_text.delta') this.#addText(event['delta']);
      else if (type === 'response.output_item.added') {
        const item = object(event['item']);
        if (item?.['type'] === 'function_call') this.#tool(item['name']);
      } else if (object(event['response']) !== undefined) {
        this.#responsesObject(object(event['response']) ?? {}, false);
      }
      return;
    }
    if (type === 'message' && Array.isArray(event['content'])) {
      this.#anthropicMessage(event);
      return;
    }
    if (event['object'] === 'response') {
      this.#responsesObject(event, true);
      return;
    }
    if (Array.isArray(event['choices'])) {
      this.#openaiChoices(event);
      return;
    }
    if (Array.isArray(event['candidates']) || object(event['usageMetadata']) !== undefined) {
      this.#gemini(event);
      return;
    }
    if (typeof event['done'] === 'boolean' && typeof event['model'] === 'string') {
      this.#ollama(event);
      return;
    }
    // Embeddings: OpenAI's list, Gemini's and Ollama's vectors.
    if (event['object'] === 'list' && Array.isArray(event['data'])) {
      this.recognized = true;
      this.model = string(event['model']) ?? this.model;
      const usage = object(event['usage']);
      this.inputTokens = number(usage?.['prompt_tokens']) ?? this.inputTokens;
      return;
    }
    if (event['embedding'] !== undefined || Array.isArray(event['embeddings'])) {
      this.recognized = true;
      this.model = string(event['model']) ?? this.model;
      this.inputTokens = number(event['prompt_eval_count']) ?? this.inputTokens;
    }
  }

  #anthropicMessage(message: Record<string, unknown> | undefined): void {
    if (message === undefined) return;
    this.recognized = true;
    this.model = string(message['model']) ?? this.model;
    this.finishReason = string(message['stop_reason']) ?? this.finishReason;
    for (const block of array(message['content'])) {
      const content = object(block);
      if (content?.['type'] === 'text') this.#addText(content['text']);
      if (content?.['type'] === 'tool_use') this.#tool(content['name']);
    }
    this.#anthropicUsage(object(message['usage']));
  }

  #anthropicUsage(usage: Record<string, unknown> | undefined): void {
    if (usage === undefined) return;
    this.inputTokens = number(usage['input_tokens']) ?? this.inputTokens;
    this.outputTokens = number(usage['output_tokens']) ?? this.outputTokens;
    this.cacheReadTokens = number(usage['cache_read_input_tokens']) ?? this.cacheReadTokens;
    this.cacheWriteTokens = number(usage['cache_creation_input_tokens']) ?? this.cacheWriteTokens;
  }

  #responsesObject(response: Record<string, unknown>, withText: boolean): void {
    this.recognized = true;
    this.model = string(response['model']) ?? this.model;
    for (const item of array(response['output'])) {
      const output = object(item);
      if (output?.['type'] === 'function_call' && withText) this.#tool(output['name']);
      if (output?.['type'] !== 'message' || !withText) continue;
      for (const part of array(output['content'])) {
        const content = object(part);
        if (content?.['type'] === 'output_text') this.#addText(content['text']);
      }
    }
    const usage = object(response['usage']);
    if (usage !== undefined) {
      this.inputTokens = number(usage['input_tokens']) ?? this.inputTokens;
      this.outputTokens = number(usage['output_tokens']) ?? this.outputTokens;
      this.cacheReadTokens =
        number(object(usage['input_tokens_details'])?.['cached_tokens']) ?? this.cacheReadTokens;
      this.reasoningTokens =
        number(object(usage['output_tokens_details'])?.['reasoning_tokens']) ??
        this.reasoningTokens;
    }
    const status = string(response['status']);
    const incomplete = string(object(response['incomplete_details'])?.['reason']);
    if (incomplete !== undefined) this.finishReason = incomplete;
    else if (status !== undefined && status !== 'in_progress' && status !== 'queued')
      this.finishReason = status;
  }

  #openaiChoices(chunk: Record<string, unknown>): void {
    this.recognized = true;
    this.model = string(chunk['model']) ?? this.model;
    for (const item of array(chunk['choices'])) {
      const choice = object(item);
      if (choice === undefined) continue;
      const message = object(choice['message']) ?? object(choice['delta']);
      this.#addText(message?.['content']);
      this.#addText(choice['text']);
      for (const call of array(message?.['tool_calls'])) {
        this.#tool(object(object(call)?.['function'])?.['name']);
      }
      this.finishReason = string(choice['finish_reason']) ?? this.finishReason;
    }
    const usage = object(chunk['usage']);
    if (usage !== undefined) {
      this.inputTokens = number(usage['prompt_tokens']) ?? this.inputTokens;
      this.outputTokens = number(usage['completion_tokens']) ?? this.outputTokens;
      this.cacheReadTokens =
        number(object(usage['prompt_tokens_details'])?.['cached_tokens']) ?? this.cacheReadTokens;
      this.reasoningTokens =
        number(object(usage['completion_tokens_details'])?.['reasoning_tokens']) ??
        this.reasoningTokens;
    }
  }

  #gemini(chunk: Record<string, unknown>): void {
    this.recognized = true;
    this.model = string(chunk['modelVersion']) ?? this.model;
    for (const item of array(chunk['candidates'])) {
      const candidate = object(item);
      for (const part of array(object(candidate?.['content'])?.['parts'])) {
        const content = object(part);
        if (content?.['thought'] === true) continue;
        this.#addText(content?.['text']);
        this.#tool(object(content?.['functionCall'])?.['name']);
      }
      this.finishReason = string(candidate?.['finishReason']) ?? this.finishReason;
    }
    const usage = object(chunk['usageMetadata']);
    if (usage !== undefined) {
      this.inputTokens = number(usage['promptTokenCount']) ?? this.inputTokens;
      this.outputTokens = number(usage['candidatesTokenCount']) ?? this.outputTokens;
      this.cacheReadTokens = number(usage['cachedContentTokenCount']) ?? this.cacheReadTokens;
      this.reasoningTokens = number(usage['thoughtsTokenCount']) ?? this.reasoningTokens;
    }
  }

  #ollama(chunk: Record<string, unknown>): void {
    this.recognized = true;
    this.model = string(chunk['model']) ?? this.model;
    const message = object(chunk['message']);
    this.#addText(message?.['content']);
    this.#addText(chunk['response']);
    for (const call of array(message?.['tool_calls'])) {
      this.#tool(object(object(call)?.['function'])?.['name']);
    }
    if (chunk['done'] === true) {
      this.finishReason = string(chunk['done_reason']) ?? this.finishReason;
      this.inputTokens = number(chunk['prompt_eval_count']) ?? this.inputTokens;
      this.outputTokens = number(chunk['eval_count']) ?? this.outputTokens;
    }
  }

  #addText(value: unknown): void {
    if (typeof value !== 'string' || value === '') return;
    this.#textLength += value.length;
    const room = this.#maxText - this.#text.length;
    if (room > 0) this.#text += value.slice(0, room);
  }

  #tool(name: unknown): void {
    if (typeof name === 'string' && name !== '' && this.toolCalls.length < 100)
      this.toolCalls.push(name);
  }
}

/**
 * Reads a streamed answer as it comes: server-sent events (`data: {…}` lines) or JSON lines
 * (Ollama). A body of plain JSON is merged once whole.
 */
export class LlmStreamReader {
  readonly #answer: LlmAnswer;
  readonly #format: 'sse' | 'ndjson' | 'json';
  readonly #maxJson: number;
  #pending = '';
  #json = '';
  #tooLong = false;

  constructor(answer: LlmAnswer, contentType: string, maxJson: number) {
    this.#answer = answer;
    this.#maxJson = maxJson;
    this.#format = /event-stream/i.test(contentType)
      ? 'sse'
      : /ndjson|jsonl/i.test(contentType)
        ? 'ndjson'
        : 'json';
  }

  get streamed(): boolean {
    return this.#format !== 'json';
  }

  push(text: string): void {
    if (this.#format === 'json') {
      if (this.#tooLong) return;
      this.#json += text;
      if (this.#json.length > this.#maxJson) {
        this.#tooLong = true;
        this.#json = '';
      }
      return;
    }
    this.#pending += text;
    let newline = this.#pending.indexOf('\n');
    while (newline !== -1) {
      this.#line(this.#pending.slice(0, newline));
      this.#pending = this.#pending.slice(newline + 1);
      newline = this.#pending.indexOf('\n');
    }
  }

  end(): void {
    if (this.#format === 'json') {
      if (this.#json !== '') this.#parse(this.#json);
      return;
    }
    if (this.#pending !== '') this.#line(this.#pending);
    this.#pending = '';
  }

  #line(raw: string): void {
    const line = raw.trim();
    if (line === '') return;
    if (this.#format === 'ndjson') {
      this.#parse(line);
      return;
    }
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (data === '[DONE]') return;
    this.#parse(data);
  }

  #parse(text: string): void {
    try {
      this.#answer.merge(JSON.parse(text));
    } catch {
      // Not JSON: a keep-alive comment, or an answer of another kind.
    }
  }
}

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function array(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
