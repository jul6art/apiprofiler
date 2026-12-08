import { describe, expect, it } from 'vitest';
import { describeLlmRequest, LlmAnswer, LlmStreamReader, llmTarget } from '../src/llm-parse.ts';

const target = (url: string, headers: Record<string, string> = {}, method = 'POST') =>
  llmTarget(method, new URL(url), (name) => headers[name]);

/** The answer read from a body of a given content type, as the fetch wrapper reads it. */
function read(contentType: string, ...chunks: string[]): LlmAnswer {
  const answer = new LlmAnswer(1000);
  const reader = new LlmStreamReader(answer, contentType, 1_000_000);
  for (const chunk of chunks) reader.push(chunk);
  reader.end();
  return answer;
}

const sse = (...events: object[]) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`);

describe('llmTarget', () => {
  it('recognizes the APIs, on their providers and elsewhere', () => {
    expect(target('https://api.openai.com/v1/chat/completions')).toEqual({
      api: 'openai',
      provider: 'openai',
      operation: 'chat',
    });
    expect(target('https://api.openai.com/v1/responses')).toMatchObject({
      operation: 'responses',
    });
    expect(target('https://api.groq.com/openai/v1/chat/completions')).toMatchObject({
      api: 'openai',
      provider: 'groq',
    });
    expect(target('https://openrouter.ai/api/v1/embeddings')).toMatchObject({
      provider: 'openrouter',
      operation: 'embeddings',
    });
    expect(
      target(
        'https://acme.openai.azure.com/openai/deployments/gpt-4o-prod/chat/completions?api-version=1',
      ),
    ).toMatchObject({ provider: 'azure-openai', model: 'gpt-4o-prod' });
    expect(target('http://127.0.0.1:1234/v1/chat/completions')).toMatchObject({
      api: 'openai',
      provider: '127.0.0.1:1234',
    });
    expect(target('https://api.anthropic.com/v1/messages')).toEqual({
      api: 'anthropic',
      provider: 'anthropic',
      operation: 'messages',
    });
    expect(
      target(
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse&key=k',
      ),
    ).toEqual({
      api: 'gemini',
      provider: 'gemini',
      operation: 'generate',
      model: 'gemini-2.5-flash',
      stream: true,
    });
    expect(target('http://localhost:11434/api/chat')).toEqual({
      api: 'ollama',
      provider: 'ollama',
      operation: 'chat',
    });
  });

  it('leaves alone what only looks like one', () => {
    expect(target('https://api.openai.com/v1/chat/completions', {}, 'GET')).toBeUndefined();
    expect(target('https://chat.example.com/v1/messages')).toBeUndefined();
    expect(target('https://api.example.com/orders')).toBeUndefined();
    // Anthropic's API elsewhere is told by its header; an /api/chat elsewhere, by its answer.
    expect(target('http://proxy.test/v1/messages', { 'anthropic-version': '2023-06-01' })).toEqual({
      api: 'anthropic',
      provider: 'proxy.test',
      operation: 'messages',
    });
    expect(target('http://app.test/api/chat')).toMatchObject({ needsShape: true });
  });
});

describe('describeLlmRequest', () => {
  it('reads the model, the stream and the number of messages', () => {
    expect(describeLlmRequest({ model: 'gpt-4o', stream: true, messages: [{}, {}, {}] })).toEqual({
      model: 'gpt-4o',
      stream: true,
      messages: 3,
    });
    expect(describeLlmRequest({ model: 'o3', input: 'Hi' })).toEqual({ model: 'o3', messages: 1 });
    expect(describeLlmRequest({ contents: [{}, {}] })).toEqual({ messages: 2 });
    expect(describeLlmRequest('nope')).toEqual({});
  });
});

describe('LlmAnswer', () => {
  it('reads an answer of OpenAI chat completions, and its stream', () => {
    const whole = read(
      'application/json',
      JSON.stringify({
        model: 'gpt-4o-2024-08-06',
        choices: [
          {
            message: { content: 'Hello', tool_calls: [{ function: { name: 'lookup' } }] },
            finish_reason: 'tool_calls',
          },
        ],
        usage: {
          prompt_tokens: 12,
          completion_tokens: 5,
          prompt_tokens_details: { cached_tokens: 8 },
          completion_tokens_details: { reasoning_tokens: 2 },
        },
      }),
    );
    expect(whole).toMatchObject({
      model: 'gpt-4o-2024-08-06',
      inputTokens: 12,
      outputTokens: 5,
      cacheReadTokens: 8,
      reasoningTokens: 2,
      finishReason: 'tool_calls',
      toolCalls: ['lookup'],
      text: 'Hello',
      recognized: true,
    });
    const streamed = read(
      'text/event-stream',
      ...sse(
        { model: 'gpt-4o', choices: [{ delta: { content: 'Hel' } }] },
        { model: 'gpt-4o', choices: [{ delta: { content: 'lo' }, finish_reason: 'stop' }] },
        { model: 'gpt-4o', choices: [], usage: { prompt_tokens: 3, completion_tokens: 2 } },
      ),
      'data: [DONE]\n\n',
    );
    expect(streamed).toMatchObject({ text: 'Hello', finishReason: 'stop', inputTokens: 3 });
  });

  it("reads OpenAI's responses API, whole and streamed", () => {
    const whole = read(
      'application/json',
      JSON.stringify({
        object: 'response',
        model: 'o3',
        status: 'completed',
        output: [
          { type: 'reasoning' },
          { type: 'message', content: [{ type: 'output_text', text: 'Done' }] },
        ],
        usage: {
          input_tokens: 40,
          output_tokens: 9,
          output_tokens_details: { reasoning_tokens: 6 },
        },
      }),
    );
    expect(whole).toMatchObject({ text: 'Done', inputTokens: 40, reasoningTokens: 6 });
    expect(whole.finishReason).toBe('completed');
    const streamed = read(
      'text/event-stream',
      ...sse(
        { type: 'response.created', response: { model: 'o3', status: 'in_progress' } },
        { type: 'response.output_item.added', item: { type: 'function_call', name: 'search' } },
        { type: 'response.output_text.delta', delta: 'Do' },
        { type: 'response.output_text.delta', delta: 'ne' },
        {
          type: 'response.completed',
          response: {
            model: 'o3',
            status: 'completed',
            output: [{ type: 'message', content: [{ type: 'output_text', text: 'Done' }] }],
            usage: { input_tokens: 40, output_tokens: 9 },
          },
        },
      ),
    );
    expect(streamed).toMatchObject({
      text: 'Done',
      toolCalls: ['search'],
      outputTokens: 9,
      finishReason: 'completed',
    });
  });

  it("reads Anthropic's messages, whole and streamed", () => {
    const whole = read(
      'application/json',
      JSON.stringify({
        type: 'message',
        model: 'claude-sonnet-4-5',
        content: [
          { type: 'text', text: 'Hi' },
          { type: 'tool_use', name: 'weather' },
        ],
        stop_reason: 'tool_use',
        usage: {
          input_tokens: 20,
          output_tokens: 4,
          cache_read_input_tokens: 100,
          cache_creation_input_tokens: 50,
        },
      }),
    );
    expect(whole).toMatchObject({
      text: 'Hi',
      toolCalls: ['weather'],
      finishReason: 'tool_use',
      cacheReadTokens: 100,
      cacheWriteTokens: 50,
    });
    const streamed = read(
      'text/event-stream',
      'event: message_start\n',
      ...sse({
        type: 'message_start',
        message: {
          model: 'claude-sonnet-4-5',
          content: [],
          usage: { input_tokens: 20, output_tokens: 1 },
        },
      }),
      ...sse(
        { type: 'content_block_start', content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi' } },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: ' there' } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } },
        { type: 'message_stop' },
      ),
    );
    expect(streamed).toMatchObject({
      model: 'claude-sonnet-4-5',
      text: 'Hi there',
      inputTokens: 20,
      outputTokens: 7,
      finishReason: 'end_turn',
    });
  });

  it('reads Gemini and Ollama, and stream chunks cut anywhere', () => {
    const gemini = read(
      'application/json',
      JSON.stringify([
        { candidates: [{ content: { parts: [{ text: 'Bon' }] } }] },
        {
          candidates: [{ content: { parts: [{ text: 'jour' }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 6, candidatesTokenCount: 2, thoughtsTokenCount: 3 },
          modelVersion: 'gemini-2.5-flash',
        },
      ]),
    );
    expect(gemini).toMatchObject({
      text: 'Bonjour',
      inputTokens: 6,
      outputTokens: 2,
      reasoningTokens: 3,
      finishReason: 'STOP',
      model: 'gemini-2.5-flash',
    });
    const lines = [
      { model: 'llama3.2', message: { content: 'Sal' }, done: false },
      { model: 'llama3.2', message: { content: 'ut' }, done: false },
      { model: 'llama3.2', done: true, done_reason: 'stop', prompt_eval_count: 11, eval_count: 4 },
    ]
      .map((line) => `${JSON.stringify(line)}\n`)
      .join('');
    const ollama = read(
      'application/x-ndjson',
      lines.slice(0, 30),
      lines.slice(30, 77),
      lines.slice(77),
    );
    expect(ollama).toMatchObject({
      text: 'Salut',
      inputTokens: 11,
      outputTokens: 4,
      finishReason: 'stop',
    });
  });

  it('reads the errors, cuts the text, and knows an answer of another kind', () => {
    expect(
      read('application/json', '{"error":{"message":"Rate limit reached","type":"tokens"}}').error,
    ).toBe('Rate limit reached');
    const long = new LlmAnswer(4);
    long.merge({ choices: [{ message: { content: 'abcdefgh' } }] });
    expect([long.text, long.truncated]).toEqual(['abcd', true]);
    expect(read('application/json', '{"ok":true}').recognized).toBe(false);
  });
});
