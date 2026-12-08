import type {
  InstrumentationConfig,
  InstrumentationModuleDefinition,
} from '@opentelemetry/instrumentation';
import {
  InstrumentationBase,
  InstrumentationNodeModuleDefinition,
} from '@opentelemetry/instrumentation';
import type { Runtime } from '../runtime.ts';

type Address = string | { readonly name?: string; readonly address?: string };
interface MailOptions {
  readonly from?: Address;
  readonly to?: Address | readonly Address[];
  readonly cc?: Address | readonly Address[];
  readonly bcc?: Address | readonly Address[];
  readonly subject?: string;
  readonly text?: unknown;
  readonly html?: unknown;
  readonly attachments?: readonly { readonly filename?: unknown; readonly contentType?: unknown }[];
}
interface Transporter {
  sendMail(mail: MailOptions, callback?: (error: Error | null, info: unknown) => void): unknown;
}
type CreateTransport = (...args: unknown[]) => Transporter;

const wrapped = new WeakSet<object>();

/**
 * Records the e-mails sent with nodemailer in the current profile: its transporters' sendMail
 * is wrapped when createTransport makes them. Nodemailer has no OpenTelemetry instrumentation
 * of its own; this one creates no span, it only records.
 */
export class NodemailerInstrumentation extends InstrumentationBase<InstrumentationConfig> {
  readonly #runtime: Runtime;

  constructor(runtime: Runtime) {
    super('@apiprofiler/instrumentation-nodemailer', '0.0.0', {});
    this.#runtime = runtime;
  }

  protected init(): InstrumentationModuleDefinition[] {
    return [
      new InstrumentationNodeModuleDefinition(
        'nodemailer',
        ['>=6.0.0 <12'],
        (moduleExports: Record<string, unknown>) => {
          const runtime = this.#runtime;
          const targets = [moduleExports, moduleExports['default']].filter(
            (target): target is Record<string, unknown> =>
              typeof target === 'object' && target !== null,
          );
          for (const target of targets) {
            const original = target['createTransport'];
            if (typeof original !== 'function' || wrapped.has(original)) continue;
            const createTransport = function (this: unknown, ...args: unknown[]): Transporter {
              const transporter = (original as CreateTransport).apply(this, args);
              watchTransporter(runtime, transporter);
              return transporter;
            };
            wrapped.add(createTransport);
            try {
              target['createTransport'] = createTransport;
            } catch {
              // A frozen namespace: the default export, wrapped too, covers most imports.
            }
          }
          return moduleExports;
        },
      ),
    ];
  }
}

function watchTransporter(runtime: Runtime, transporter: Transporter): void {
  const sendMail = transporter.sendMail.bind(transporter);
  transporter.sendMail = (mail, callback) => {
    const profile = runtime.currentProfile();
    if (profile === undefined) return sendMail(mail, callback);
    const recorder = runtime.recorder;
    const started = recorder.now();
    const done = (error: unknown, info: unknown): void => {
      try {
        const messageId = (info as { messageId?: unknown } | null)?.messageId;
        profile.addMail({
          ...(mail.from === undefined ? {} : { from: address(mail.from) }),
          to: addresses(mail.to),
          cc: addresses(mail.cc),
          bcc: addresses(mail.bcc),
          ...(typeof mail.subject === 'string' ? { subject: mail.subject } : {}),
          ...textOf('text', mail.text),
          ...textOf('html', mail.html),
          attachments: (mail.attachments ?? []).map((attachment) => ({
            filename: typeof attachment.filename === 'string' ? attachment.filename : 'attachment',
            ...(typeof attachment.contentType === 'string'
              ? { contentType: attachment.contentType }
              : {}),
          })),
          startTime: started,
          durationMs: recorder.now() - started,
          ...(typeof messageId === 'string' ? { messageId } : {}),
          ...(error instanceof Error ? { error: error.message } : {}),
        });
      } catch (failure) {
        runtime.reportError(failure);
      }
    };
    if (callback !== undefined) {
      return sendMail(mail, (error, info) => {
        done(error, info);
        callback(error, info);
      });
    }
    const result = sendMail(mail);
    if (!(result instanceof Promise)) return result;
    // The promise the application gets settles as nodemailer's does: an unhandled rejection stays one.
    return result.then(
      (info: unknown) => {
        done(null, info);
        return info;
      },
      (error: unknown) => {
        done(error, undefined);
        throw error;
      },
    );
  };
}

function address(value: Address): string {
  if (typeof value === 'string') return value;
  if (value.name !== undefined && value.address !== undefined)
    return `${value.name} <${value.address}>`;
  return value.address ?? value.name ?? '';
}

function addresses(value: Address | readonly Address[] | undefined): string[] {
  if (value === undefined) return [];
  const list = Array.isArray(value) ? (value as readonly Address[]) : [value as Address];
  return list
    .flatMap((item) =>
      typeof item === 'string' ? item.split(',').map((part) => part.trim()) : [address(item)],
    )
    .filter((item) => item !== '');
}

function textOf(key: 'text' | 'html', value: unknown): { text?: string } | { html?: string } {
  if (typeof value === 'string') return { [key]: value };
  if (value instanceof Uint8Array) return { [key]: Buffer.from(value).toString('utf8') };
  return {};
}
