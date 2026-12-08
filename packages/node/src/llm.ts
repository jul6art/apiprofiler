import { createHash } from 'node:crypto';
import type { ActiveProfile } from '@apiprofiler/core';
import { describeLlmRequest, LlmAnswer, LlmStreamReader, llmTarget } from './llm-parse.ts';
import type { Runtime } from './runtime.ts';

const WATCHED = Symbol('apiprofiler.llm');
/** A JSON answer longer than this is not parsed: its tokens are left unknown. */
const MAX_JSON = 8 * 1024 * 1024;

type Fetch = typeof globalThis.fetch;

/**
 * Sees the calls to language models through `fetch`, which the SDKs use (openai,
 * @anthropic-ai/sdk, the AI SDK's providers, LangChain's): the request goes as it is, and a copy of
 * the answer, streamed or not, is read on the side for its model, tokens and text. A client that
 * kept `fetch` before the profiler started is not seen: under the preload, the profiler starts
 * first. Returns the function that puts `fetch` back.
 */
export function watchLlmCalls(runtime: Runtime): () => void {
  const original = globalThis.fetch;
  if (typeof original !== 'function' || WATCHED in original) return () => {};
  const watched = function fetch(
    this: unknown,
    input: Parameters<Fetch>[0],
    init?: Parameters<Fetch>[1],
  ): ReturnType<Fetch> {
    let call: Started | undefined;
    try {
      call = start(runtime, input, init);
    } catch (error) {
      runtime.reportError(error);
    }
    const pending = original.call(this, input, init);
    if (call === undefined) return pending;
    const started = call;
    return pending.then(
      (response) => {
        try {
          observe(runtime, started, response);
        } catch (error) {
          started.profile.spanEnded();
          runtime.reportError(error);
        }
        return response;
      },
      (error: unknown) => {
        finish(runtime, started, new LlmAnswer(0), {
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      },
    );
  };
  Object.defineProperty(watched, WATCHED, { value: true });
  globalThis.fetch = watched as Fetch;
  return () => {
    if (globalThis.fetch === (watched as Fetch)) globalThis.fetch = original;
  };
}

interface Started {
  readonly profile: ActiveProfile;
  readonly target: NonNullable<ReturnType<typeof llmTarget>>;
  readonly url: string;
  readonly startTime: number;
  readonly body: unknown;
  readonly fingerprint: string;
  readonly stream: boolean | undefined;
}

function start(
  runtime: Runtime,
  input: Parameters<Fetch>[0],
  init: Parameters<Fetch>[1],
): Started | undefined {
  const profile = runtime.currentProfile();
  if (profile === undefined) return undefined;
  const request = input instanceof Request ? input : undefined;
  const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const url = URL.canParse(href) ? new URL(href) : undefined;
  if (url === undefined) return undefined;
  // The headers are read only when the URL needs them (Anthropic's API elsewhere than its host).
  let headers: Headers | undefined;
  const target = llmTarget(init?.method ?? request?.method ?? 'GET', url, (name) => {
    headers ??= new Headers(init?.headers ?? request?.headers);
    return headers.get(name) ?? undefined;
  });
  if (target === undefined) return undefined;
  const text = bodyText(init?.body);
  let body: unknown;
  if (text !== undefined) {
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
  }
  profile.spanStarted();
  return {
    profile,
    target,
    url: url.href,
    startTime: runtime.recorder.now(),
    body,
    fingerprint: createHash('sha256')
      .update(`${url.origin}${url.pathname}\n${text ?? ''}`)
      .digest('hex')
      .slice(0, 16),
    stream: target.stream ?? describeLlmRequest(body).stream,
  };
}

/** The body of a request as text, when the SDK gave it as a string or bytes (they all do). */
function bodyText(body: unknown): string | undefined {
  if (typeof body === 'string') return body;
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(body));
  return undefined;
}

/** Reads a copy of the answer on the side; the application reads the answer itself. */
function observe(runtime: Runtime, call: Started, response: Response): void {
  const maxText = runtime.recorder.limits.bodyBytes;
  const answer = new LlmAnswer(maxText);
  const reader = new LlmStreamReader(answer, response.headers.get('content-type') ?? '', MAX_JSON);
  const copy = response.body === null ? undefined : response.clone().body;
  if (copy === undefined || copy === null) {
    finish(runtime, call, answer, { status: response.status });
    return;
  }
  const decoder = new TextDecoder();
  const stream = copy.getReader();
  let firstChunk: number | undefined;
  const read = async (): Promise<void> => {
    for (;;) {
      const { done, value } = await stream.read();
      if (done) break;
      firstChunk ??= runtime.recorder.now();
      reader.push(decoder.decode(value, { stream: true }));
    }
    reader.push(decoder.decode());
    reader.end();
  };
  read().then(
    () =>
      finish(runtime, call, answer, {
        status: response.status,
        streamed: reader.streamed,
        ...(firstChunk === undefined ? {} : { firstChunk }),
      }),
    (error: unknown) =>
      finish(runtime, call, answer, {
        status: response.status,
        streamed: reader.streamed,
        error: error instanceof Error ? error.message : String(error),
      }),
  );
}

function finish(
  runtime: Runtime,
  call: Started,
  answer: LlmAnswer,
  outcome: { status?: number; streamed?: boolean; firstChunk?: number; error?: string },
): void {
  const { profile, target } = call;
  try {
    // Ollama's `/api/chat` on another port: an answer of another shape is another API's.
    if (target.needsShape === true && !answer.recognized) return;
    const status = outcome.status;
    const failed = status !== undefined && status >= 400;
    const error = outcome.error ?? (failed ? (answer.error ?? `HTTP ${status}`) : undefined);
    const request = describeLlmRequest(call.body);
    const model = target.model ?? request.model;
    const stream = outcome.streamed === true || call.stream === true;
    const captureBodies = runtime.options.captureBodies;
    profile.addLlmCall({
      api: target.api,
      provider: target.provider,
      operation: target.operation,
      ...(model === undefined ? {} : { model }),
      ...(answer.model === undefined || answer.model === model
        ? {}
        : { responseModel: answer.model }),
      url: call.url,
      stream,
      ...(status === undefined ? {} : { status }),
      ...(answer.inputTokens === undefined ? {} : { inputTokens: answer.inputTokens }),
      ...(answer.outputTokens === undefined ? {} : { outputTokens: answer.outputTokens }),
      ...(answer.cacheReadTokens === undefined ? {} : { cacheReadTokens: answer.cacheReadTokens }),
      ...(answer.cacheWriteTokens === undefined
        ? {}
        : { cacheWriteTokens: answer.cacheWriteTokens }),
      ...(answer.reasoningTokens === undefined ? {} : { reasoningTokens: answer.reasoningTokens }),
      ...(answer.finishReason === undefined ? {} : { finishReason: answer.finishReason }),
      ...(request.messages === undefined ? {} : { messages: request.messages }),
      ...(answer.toolCalls.length === 0 ? {} : { toolCalls: answer.toolCalls }),
      startTime: call.startTime,
      durationMs: runtime.recorder.now() - call.startTime,
      ...(stream && outcome.firstChunk !== undefined
        ? { firstChunkMs: outcome.firstChunk - call.startTime }
        : {}),
      ...(captureBodies && call.body !== undefined ? { request: call.body } : {}),
      ...(captureBodies && answer.text !== '' ? { answer: answer.text } : {}),
      ...(captureBodies && answer.truncated ? { truncated: true } : {}),
      fingerprint: call.fingerprint,
      ...(error === undefined ? {} : { error }),
    });
  } catch (failure) {
    runtime.reportError(failure);
  } finally {
    profile.spanEnded();
  }
}
