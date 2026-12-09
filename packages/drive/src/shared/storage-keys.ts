import { randomBytes } from 'node:crypto';
import { normalize_owner_id } from '@wisecom/atlas-core/services/shared/identifier-normalization';

/**
 * Extra explanation appended to an invalid-segment error. SharePoint uses it to name the real
 * cause: a URL in a key segment means a caller skipped site resolution (issue #90), and blaming
 * the key alone sends the operator to the wrong layer.
 */
export type InvalidSegmentHint = (value: string) => string;

/** Every key and prefix a drive workload writes, all under one `<workload>/` namespace. */
export interface DriveStorageKeys {
  /** Prefix for content-addressed file blobs. */
  readonly data_prefix: string;
  /** Prefix for multipart staging objects before the deduplication copy. */
  readonly staging_prefix: string;
  /** Prefix for snapshot manifest JSON objects. */
  readonly manifest_prefix: string;
  /** Prefix for version index objects (one per backup run, plus legacy per-file objects). */
  readonly index_prefix: string;
  /** Prefix for sync metadata, such as delta cursors. */
  readonly meta_prefix: string;
  /** Prefix for the entry parts of a manifest too large for one document (#920). */
  readonly manifest_parts_prefix: string;
  /** Ensures a single path segment is safe for S3-style keys (no traversal or extra slashes). */
  validate_key_segment(value: string): void;
  /** Builds the storage key for a stored file blob from its keyed content name (issue #446). */
  data_key(owner_id: string, content_name: string): string;
  /** The directory every blob of one owning segment lives in, which its ciphertext is bound to. */
  data_prefix_for(owner_id: string): string;
  /** Builds the key for a snapshot manifest. */
  manifest_key(owner_id: string, snapshot_id: string): string;
  /** Builds the prefix for listing all manifests of one owning segment. */
  manifest_prefix_for(owner_id: string): string;
  /** Returns the root prefix for all manifests of the workload. */
  manifest_root_prefix(): string;
  /** Builds the key of one entry part of a multi-part manifest, numbered from 0. */
  manifest_part_key(owner_id: string, snapshot_id: string, part_index: number): string;
  /** Builds the prefix holding every entry part of one multi-part manifest. */
  manifest_snapshot_parts_prefix(owner_id: string, snapshot_id: string): string;
  /** Builds the prefix holding the entry parts of every multi-part manifest of one owning segment. */
  manifest_parts_prefix_for(owner_id: string): string;
  /** Builds the key for one backup run's version index object (issue #161). */
  run_index_key(owner_id: string, snapshot_id: string): string;
  /**
   * Prefix listing every version index object of one owning segment. Covers both the per-run
   * objects and the legacy per-file objects written before issue #161, so reads keep seeing
   * history recorded by older Atlas versions.
   */
  index_prefix_for(owner_id: string): string;
  /** Returns the root prefix for all version index objects of the workload. */
  index_root_prefix(): string;
  /** Builds a unique staging key for the multipart upload of a file. */
  staging_key(owner_id: string, item_id: string): string;
  /** Builds the prefix for listing staging objects. */
  staging_prefix_for(owner_id: string): string;
  /** Builds the key for the delta cursor state when it is stored as one document. */
  delta_cursor_key(owner_id: string): string;
  /** Builds the key of the head document of a multi-part delta cursor (#920). */
  delta_cursor_head_key(owner_id: string): string;
  /** Builds the key of one content-named part of a multi-part delta cursor. */
  delta_cursor_part_key(owner_id: string, part_name: string): string;
  /** Builds the prefix holding the head and parts of a multi-part delta cursor. */
  delta_cursor_parts_prefix(owner_id: string): string;
  /** Builds the key for the owning segment's snapshot summary index (#625). */
  snapshot_summary_key(owner_id: string): string;
}

/** The six namespace prefixes every key of one workload is built under. */
type DriveKeyPrefixes = Pick<
  DriveStorageKeys,
  | 'data_prefix'
  | 'staging_prefix'
  | 'manifest_prefix'
  | 'index_prefix'
  | 'meta_prefix'
  | 'manifest_parts_prefix'
>;

/** Validation shared by every key builder of one workload. */
interface KeySegmentGuard {
  /** Throws when one path segment is not safe in an S3-style key. */
  readonly validate_key_segment: (value: string) => void;
  /** Validates the owning segment and returns its normalized form. */
  readonly owning_segment: (owner_id: string) => string;
}

/**
 * Builds the key layout for one drive workload. The two providers differ only in the namespace
 * and in how an invalid segment is explained, so the layout itself lives here once: a key written
 * by one provider and read back by the other would be a silent data-loss bug, and a single builder
 * is what keeps the two from drifting apart.
 */
export function build_drive_storage_keys(
  workload: string,
  invalid_segment_hint?: InvalidSegmentHint,
): DriveStorageKeys {
  const prefixes = build_drive_key_prefixes(workload);
  const guard = build_key_segment_guard(invalid_segment_hint);
  return {
    ...prefixes,
    validate_key_segment: guard.validate_key_segment,
    ...build_data_keys(prefixes, guard),
    ...build_manifest_keys(prefixes, guard),
    ...build_index_keys(prefixes, guard),
    ...build_staging_keys(prefixes, guard),
    ...build_meta_keys(prefixes, guard),
  };
}

/** Derives the namespace prefixes of one workload. */
function build_drive_key_prefixes(workload: string): DriveKeyPrefixes {
  return {
    data_prefix: `${workload}/data`,
    staging_prefix: `${workload}/staging`,
    manifest_prefix: `${workload}/manifests`,
    index_prefix: `${workload}/index`,
    meta_prefix: `${workload}/_meta`,
    manifest_parts_prefix: `${workload}/manifest-parts`,
  };
}

/** Builds the segment validator and the owning-segment backstop, explaining errors with `hint`. */
function build_key_segment_guard(invalid_segment_hint?: InvalidSegmentHint): KeySegmentGuard {
  function validate_key_segment(value: string): void {
    if (value === '' || value === '.' || value === '..') {
      throw new Error(`Invalid storage key segment: ${JSON.stringify(value)}`);
    }
    for (let i = 0; i < value.length; i++) {
      const ch = value.charCodeAt(i);
      if (ch === 47 || ch === 92 || ch === 0) {
        const hint = invalid_segment_hint?.(value) ?? '';
        throw new Error(`Invalid storage key segment: ${JSON.stringify(value)}${hint}`);
      }
    }
  }

  /**
   * Validates the owning segment and returns it in the one case every path agrees on. Services
   * normalize on entry; this is the backstop that keeps a path which forgets from writing a
   * second prefix for the same owner (issue #38).
   */
  function owning_segment(owner_id: string): string {
    validate_key_segment(owner_id);
    return normalize_owner_id(owner_id);
  }

  return { validate_key_segment, owning_segment };
}

/** Keys of the content-addressed file blobs. */
function build_data_keys(
  { data_prefix }: DriveKeyPrefixes,
  { validate_key_segment, owning_segment }: KeySegmentGuard,
): Pick<DriveStorageKeys, 'data_key' | 'data_prefix_for'> {
  return {
    data_key(owner_id, content_name): string {
      const owner = owning_segment(owner_id);
      validate_key_segment(content_name);
      return `${data_prefix}/${owner}/${content_name}`;
    },
    data_prefix_for(owner_id): string {
      return `${data_prefix}/${owning_segment(owner_id)}/`;
    },
  };
}

/** Keys of snapshot manifests and of the entry parts of a multi-part manifest. */
function build_manifest_keys(
  { manifest_prefix, manifest_parts_prefix }: DriveKeyPrefixes,
  { validate_key_segment, owning_segment }: KeySegmentGuard,
): Pick<
  DriveStorageKeys,
  | 'manifest_key'
  | 'manifest_prefix_for'
  | 'manifest_root_prefix'
  | 'manifest_part_key'
  | 'manifest_snapshot_parts_prefix'
  | 'manifest_parts_prefix_for'
> {
  function snapshot_parts_prefix(owner_id: string, snapshot_id: string): string {
    const owner = owning_segment(owner_id);
    validate_key_segment(snapshot_id);
    return `${manifest_parts_prefix}/${owner}/${snapshot_id}/`;
  }

  return {
    manifest_key(owner_id, snapshot_id): string {
      const owner = owning_segment(owner_id);
      validate_key_segment(snapshot_id);
      return `${manifest_prefix}/${owner}/${snapshot_id}.json`;
    },
    manifest_prefix_for(owner_id): string {
      return `${manifest_prefix}/${owning_segment(owner_id)}/`;
    },
    manifest_root_prefix(): string {
      return `${manifest_prefix}/`;
    },
    manifest_part_key(owner_id, snapshot_id, part_index): string {
      const prefix = snapshot_parts_prefix(owner_id, snapshot_id);
      if (!Number.isSafeInteger(part_index) || part_index < 0) {
        throw new Error(`Invalid manifest part index: ${String(part_index)}`);
      }
      return `${prefix}${String(part_index).padStart(5, '0')}.json`;
    },
    manifest_snapshot_parts_prefix: snapshot_parts_prefix,
    manifest_parts_prefix_for(owner_id): string {
      return `${manifest_parts_prefix}/${owning_segment(owner_id)}/`;
    },
  };
}

/** Keys of the version index objects. */
function build_index_keys(
  { index_prefix }: DriveKeyPrefixes,
  { validate_key_segment, owning_segment }: KeySegmentGuard,
): Pick<DriveStorageKeys, 'run_index_key' | 'index_prefix_for' | 'index_root_prefix'> {
  return {
    run_index_key(owner_id, snapshot_id): string {
      const owner = owning_segment(owner_id);
      validate_key_segment(snapshot_id);
      return `${index_prefix}/${owner}/runs/${snapshot_id}.json`;
    },
    index_prefix_for(owner_id): string {
      return `${index_prefix}/${owning_segment(owner_id)}/`;
    },
    index_root_prefix(): string {
      return `${index_prefix}/`;
    },
  };
}

/** Keys of the multipart staging objects. */
function build_staging_keys(
  { staging_prefix }: DriveKeyPrefixes,
  { validate_key_segment, owning_segment }: KeySegmentGuard,
): Pick<DriveStorageKeys, 'staging_key' | 'staging_prefix_for'> {
  return {
    staging_key(owner_id, item_id): string {
      const owner = owning_segment(owner_id);
      validate_key_segment(item_id);
      const suffix = randomBytes(4).toString('hex');
      return `${staging_prefix}/${owner}/${item_id}-${suffix}`;
    },
    staging_prefix_for(owner_id): string {
      return `${staging_prefix}/${owning_segment(owner_id)}/`;
    },
  };
}

/** Keys of the sync metadata: the delta cursor in either layout and the snapshot summary index. */
function build_meta_keys(
  { meta_prefix }: DriveKeyPrefixes,
  { validate_key_segment, owning_segment }: KeySegmentGuard,
): Pick<
  DriveStorageKeys,
  | 'delta_cursor_key'
  | 'delta_cursor_head_key'
  | 'delta_cursor_part_key'
  | 'delta_cursor_parts_prefix'
  | 'snapshot_summary_key'
> {
  function cursor_parts_prefix(owner_id: string): string {
    return `${meta_prefix}/${owning_segment(owner_id)}/delta/`;
  }

  return {
    delta_cursor_key(owner_id): string {
      return `${meta_prefix}/${owning_segment(owner_id)}/delta.json`;
    },
    delta_cursor_head_key(owner_id): string {
      return `${cursor_parts_prefix(owner_id)}head.json`;
    },
    delta_cursor_part_key(owner_id, part_name): string {
      validate_key_segment(part_name);
      return `${cursor_parts_prefix(owner_id)}parts/${part_name}.json`;
    },
    delta_cursor_parts_prefix: cursor_parts_prefix,
    snapshot_summary_key(owner_id): string {
      return `${meta_prefix}/${owning_segment(owner_id)}/snapshots.json`;
    },
  };
}
