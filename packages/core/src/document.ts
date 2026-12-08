import type { BuiltInCollectors } from './collectors.ts';
import type { Alert, ProfileHeader, SpanRecord } from './profile.ts';

/**
 * A profile as it is written, its built-in panels typed: the source of the published JSON schema
 * (`@apiprofiler/core/profile.schema.json`). Another key of `collectors` is a custom panel.
 */
export interface ProfileDocument extends ProfileHeader {
  readonly collectors: BuiltInCollectors & { readonly [panel: string]: unknown };
  readonly spans: readonly SpanRecord[];
  readonly alerts: readonly Alert[];
}
