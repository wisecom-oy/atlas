import type { OperationControlOptions } from '@/ports/atlas/progress-event.port';

/** Which content keys to look up, and how to stop the read. */
export interface ReferencedContentQuery extends Pick<
  OperationControlOptions,
  'should_interrupt' | 'abort_signal'
> {
  /** Storage keys of the owner's content objects, exactly as a bucket listing returns them. */
  readonly candidates: readonly string[];
}

/** Why the references of an owner could not be determined. */
export type UnknownReferencesReason =
  /** A manifest, version index or shard is damaged, missing, or written by a newer Atlas. */
  | 'unreadable_objects'
  /** The owner has a manifest or version index under `_quarantine/`. */
  | 'quarantined_objects'
  /** The owner has no snapshot. A prune then deletes no content either. */
  | 'no_snapshots'
  /** An object the references are read from was written or removed during the call. */
  | 'changed_during_read'
  /** The caller cancelled the call. */
  | 'interrupted';

/** Every candidate, sorted into exactly one of the two lists, in the order given. */
export interface KnownContentReferences {
  readonly status: 'complete';
  /** Keys a stored manifest, index or shard may reference. May hold a key nothing references. */
  readonly referenced: string[];
  /** Keys nothing the owner has stored references. */
  readonly unreferenced: string[];
}

/** No answer: nothing is known about any candidate. */
export interface UnknownContentReferences {
  readonly status: 'unknown';
  readonly reason: UnknownReferencesReason;
  /** The objects that could not be read, when the read could name them. */
  readonly unreadable_keys?: string[] | undefined;
}

export type ReferencedContentResult = KnownContentReferences | UnknownContentReferences;

/**
 * Reports which of an owner's content objects its stored manifests and indexes still reference
 * (issue #1150). Every workload binds one under its own token. Reads only, and takes no lease.
 */
export interface ReferencedContentUseCase {
  /** @throws TypeError when a candidate is not a content key of this owner. */
  find_referenced_content(
    tenant_id: string,
    owner_id: string,
    query: ReferencedContentQuery,
  ): Promise<ReferencedContentResult>;
}
