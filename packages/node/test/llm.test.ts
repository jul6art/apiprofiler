import type { IncomingMessage, ServerResponse } from 'node:http';
import Anthropic from '@anthropic-ai/sdk';
import type { LlmCollector, Profile } from '@apiprofiler/core';
import { MemoryStorage } from '@apiprofiler/core';
import OpenAI from 'openai';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Runtime } from '../src/runtime.ts';
import { start } from '../src/runtime.ts';
import { listen, waitForProfile } from './helpers.ts';

const storage = new MemoryStorage();
const originalFetch = globalThis.fetch;
let runtime: Runtime;
let model: Awaited<ReturnType<typeof listen>>;
let app: Awaited<ReturnType<typeof listen>>;

async function json(request: IncomingMessage): Promise<Record<string, unknown>> {
  let text = '';
  for await (const chunk of request) text += String(chunk);
  return JSON.parse(text) as Record<string, unknown>;
}

/** Server-sent events: OpenAI's end with [DONE], Anthropic's are named after their type. */
function events(response: ServerResponse, list: readonly object[], named = false): void {
  response.setHeader('content-type', 'text/event-stream');
  for (const event of list) {
    const name = named ? `event: ${(event as { type: string }).type}\n` : '';
    response.write(`${name}data: ${JSON.stringify(event)}\n\n`);
  }
  response.end(named ? '' : 'data: [DONE]\n\n');
}

/** A language model of a few lines: OpenAI's chat completions and Anthropic's messages. */
async function answerAsModel(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const body = await json(request);
  if (request.url === '/v1/chat/completions') {
    if (body['stream'] === true) {
      events(response, [
        { model: 'gpt-test-1', choices: [{ delta: { content: 'Hi' } }] },
        { model: 'gpt-test-1', choices: [{ delta: { content: ' there' }, finish_reason: 'stop' }] },
        { model: 'gpt-test-1', choices: [], usage: { prompt_tokens: 9, completion_tokens: 3 } },
      ]);
      return;
    }
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({
        id: 'c1',
        object: 'chat.completion',
        model: 'gpt-test-1',
        choices: [
          { index: 0, message: { role: 'assistant', content: 'Hi there' }, finish_reason: 'stop' },
        ],
        usage: { prompt_tokens: 9, completion_tokens: 3, total_tokens: 12 },
      }),
    );
  } else if (request.url === '/v1/messages') {
    events(
      response,
      [
        {
          type: 'message_start',
          message: {
            id: 'm1',
            type: 'message',
            role: 'assistant',
            model: 'claude-test',
            content: [],
            usage: { input_tokens: 15, output_tokens: 1 },
          },
        },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Bonjour' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } },
        { type: 'message_stop' },
      ],
      true,
    );
  } else {
    // An /api/chat that is not Ollama's.
    response.setHeader('content-type', 'application/json');
    response.end('{"ok":true}');
  }
}

beforeAll(async () => {
  runtime = start({ storage, port: 7417 }) as Runtime;
  model = await listen(answerAsModel);
  const openai = new OpenAI({ baseURL: `${model.url}/v1`, apiKey: 'sk-test', maxRetries: 0 });
  const anthropic = new Anthropic({ baseURL: model.url, apiKey: 'sk-ant-test', maxRetries: 0 });
  app = await listen(async (request, response) => {
    const messages = [{ role: 'user' as const, content: 'Hello' }];
    if (request.url === '/chat') {
      // The same question twice: the second answer was already there.
      for (let index = 0; index < 2; index++)
        await openai.chat.completions.create({ model: 'gpt-test', messages });
      response.end('ok');
    } else if (request.url === '/stream') {
      let text = '';
      const chunks = await openai.chat.completions.create({
        model: 'gpt-test',
        messages,
        stream: true,
        stream_options: { include_usage: true },
      });
      for await (const chunk of chunks) text += chunk.choices[0]?.delta.content ?? '';
      const stream = await anthropic.messages.create({
        model: 'claude-test',
        max_tokens: 100,
        messages,
        stream: true,
      });
      for await (const event of stream) {
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta')
          text += ` ${event.delta.text}`;
      }
      response.end(text);
    } else {
      const answer = await fetch(`${model.url}/api/chat`, {
        method: 'POST',
        body: JSON.stringify({ message: 'not a model' }),
      });
      response.end(await answer.text());
    }
  });
});

let stopped = false;
async function stop(): Promise<void> {
  if (stopped) return;
  stopped = true;
  await app.close();
  await model.close();
  await runtime.stop();
}
afterAll(stop);

async function profileOf(
  path: string,
): Promise<{ profile: Profile; text: string; timing: string | null }> {
  const response = await fetch(`${app.url}${path}`);
  const text = await response.text();
  return {
    profile: await waitForProfile(storage, response.headers.get('x-debug-token')),
    text,
    timing: response.headers.get('server-timing'),
  };
}

describe('calls to language models', () => {
  it('records what the OpenAI SDK sends and gets, and the same request sent twice', async () => {
    const { profile, timing } = await profileOf('/chat');
    // The calls ended before the response: the Server-Timing header counts them.
    expect(timing).toMatch(/llm;dur=\d+\.\d{2};desc="2 calls"/);
    const { calls } = profile.collectors['llm'] as LlmCollector;
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      api: 'openai',
      provider: new URL(model.url).host,
      operation: 'chat',
      model: 'gpt-test',
      responseModel: 'gpt-test-1',
      stream: false,
      status: 200,
      inputTokens: 9,
      outputTokens: 3,
      finishReason: 'stop',
      messages: 1,
      answer: 'Hi there',
    });
    expect(calls[0]?.fingerprint).toBe(calls[1]?.fingerprint);
    expect(profile.summary.counts).toMatchObject({ llmCalls: 2, llmTokens: 24 });
    expect(profile.alerts.map((alert) => alert.code)).toContain('llm-duplicate');
  });

  it('reads streamed answers while the application reads them', async () => {
    const { profile, text } = await profileOf('/stream');
    expect(text).toBe('Hi there Bonjour');
    const { calls } = profile.collectors['llm'] as LlmCollector;
    expect(
      calls.map((call) => [call.api, call.stream, call.inputTokens, call.outputTokens]),
    ).toEqual([
      ['openai', true, 9, 3],
      ['anthropic', true, 15, 4],
    ]);
    expect(calls[1]).toMatchObject({ provider: new URL(model.url).host, answer: 'Bonjour' });
    for (const call of calls) expect(call.firstChunkMs).toBeGreaterThanOrEqual(0);
    expect(profile.alerts.map((alert) => alert.code)).not.toContain('llm-duplicate');
  });

  it('leaves alone an /api/chat that is not a model', async () => {
    const { profile, text } = await profileOf('/other');
    expect(text).toBe('{"ok":true}');
    expect(profile.collectors['llm']).toBeUndefined();
  });

  it('puts fetch back when the profiler stops', async () => {
    expect(globalThis.fetch).not.toBe(originalFetch);
    await stop();
    expect(globalThis.fetch).toBe(originalFetch);
  });
});
