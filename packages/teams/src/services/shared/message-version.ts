import type { TeamsHostedRef, TeamsMessageRef, TeamsStoredBlobRef } from '@wisecom/atlas-types';

/** The stored version of a message a reader is shown, with the hosted contents of that version. */
export interface ShownMessageVersion {
  readonly blob: TeamsStoredBlobRef;
  readonly hosted: Record<string, TeamsHostedRef>;
  readonly hosted_missing: string[];
  /** True when the version is the last live one kept from before a deletion. */
  readonly kept_version: boolean;
}

/**
 * A deleted message shows the last live version kept before the deletion. Without one, the
 * tombstone itself is the only content there is. The kept version does not record the hosted
 * contents the backup missed, so none are listed for it.
 */
export function shown_message_version(ref: TeamsMessageRef): ShownMessageVersion {
  if (ref.deleted_at !== undefined && ref.kept !== undefined) {
    return { blob: ref.kept, hosted: ref.kept.hosted, hosted_missing: [], kept_version: true };
  }
  return {
    blob: ref,
    hosted: ref.hosted,
    hosted_missing: ref.hosted_missing ?? [],
    kept_version: false,
  };
}
