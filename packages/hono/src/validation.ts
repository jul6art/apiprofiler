import type { ActiveProfile, ValidationInput } from '@apiprofiler/core';
import type { Runtime } from '@apiprofiler/node';
import type { Context } from 'hono';

/**
 * The input a validator refused: Hono's validators (`@hono/zod-validator`,
 * `@hono/standard-validator`, `@hono/valibot-validator`…) answer 400 with `{ success: false }`
 * and the issues, in one of a few shapes. Only a JSON answer of 400 is read, from a copy.
 */
export async function describeRefusedInput(
  runtime: Runtime,
  context: Context,
  profile: ActiveProfile,
): Promise<void> {
  try {
    const response = context.res;
    if (response.status !== 400 || response.bodyUsed) return;
    if (!/^application\/(?:[\w.-]+\+)?json/i.test(response.headers.get('content-type') ?? ''))
      return;
    const length = Number(response.headers.get('content-length') ?? 0);
    if (length > 256 * 1024) return;
    const answer: unknown = await response.clone().json();
    const failure = refusedInput(answer);
    if (failure !== undefined) profile.addValidationFailure(failure);
  } catch (error) {
    // An answer that is not JSON after all is not a validator's.
    if (!(error instanceof SyntaxError)) runtime.reportError(error);
  }
}

interface Issue {
  readonly path?: readonly unknown[];
  readonly message?: unknown;
  readonly code?: unknown;
  readonly type?: unknown;
}

/** The issues of a validator's answer; undefined when the answer is not one. */
export function refusedInput(answer: unknown): ValidationInput | undefined {
  if (typeof answer !== 'object' || answer === null) return undefined;
  const { success, error, issues } = answer as {
    success?: unknown;
    error?: unknown;
    issues?: unknown;
  };
  if (success !== false) return undefined;
  const list = issueList(error) ?? (Array.isArray(issues) ? issues : undefined);
  if (list === undefined || list.length === 0) return undefined;
  return {
    source: 'hono',
    errors: list.slice(0, 100).map((issue: Issue) => {
      const path = (Array.isArray(issue?.path) ? issue.path : [])
        .map((segment: unknown) =>
          typeof segment === 'object' && segment !== null
            ? String((segment as { key?: unknown }).key)
            : String(segment),
        )
        .join('.');
      const keyword = issue?.code ?? issue?.type;
      return {
        ...(path === '' ? {} : { path }),
        message: String(issue?.message ?? 'invalid'),
        ...(typeof keyword === 'string' ? { keyword } : {}),
      };
    }),
  };
}

/** Standard Schema's issues, Zod 3's error, or Zod 4's, whose message is the issues as JSON. */
function issueList(error: unknown): Issue[] | undefined {
  if (Array.isArray(error)) return error as Issue[];
  if (typeof error !== 'object' || error === null) return undefined;
  const { issues, name, message } = error as {
    issues?: unknown;
    name?: unknown;
    message?: unknown;
  };
  if (Array.isArray(issues)) return issues as Issue[];
  if (name === 'ZodError' && typeof message === 'string') {
    try {
      const parsed: unknown = JSON.parse(message);
      return Array.isArray(parsed) ? (parsed as Issue[]) : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}
