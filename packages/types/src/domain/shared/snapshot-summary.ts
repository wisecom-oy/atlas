import type { ManifestObjectLockEffectivePolicy, MailboxPurpose } from '@/domain/outlook/manifest';

/**
 * One snapshot as an owner's summary index records it: identity, time and totals, without the
 * entries. Listing an owner's snapshots reads these instead of decrypting every manifest (#625).
 */
export interface SnapshotSummary {
  readonly snapshot_id: string;
  readonly created_at: Date;
  /** Storage key of the manifest this row describes. */
  readonly manifest_key: string;
  /** Entries in this snapshot's own manifest, which holds one run's delta. */
  readonly entry_count: number;
  readonly total_size_bytes: number;
  /**
   * The manifest's `builds_on`. Absent on the row of a manifest that has none, and on every row an
   * older release rewrote, since it keeps only the fields it knows (issue #1217).
   */
  readonly builds_on?: string | null | undefined;
}

/** Characters in one hashed object ID in an Outlook summary row (96 bits, base64url). */
export const HASHED_OBJECT_ID_LENGTH = 16;

/** One folder's totals within a single snapshot's own entries. */
export interface SnapshotFolderTotals {
  readonly folder_id: string;
  readonly message_count: number;
  readonly total_size_bytes: number;
  readonly attachment_count: number;
  readonly attachment_size_bytes: number;
}

/**
 * The per-snapshot figures `stats` and `outlook list` sum, recorded beside the row's totals (#726).
 * Each is computed from one manifest, so a sum over rows equals the sum over manifests.
 */
export interface OutlookSnapshotAggregates {
  /** Entry sizes plus attachment sizes: the message bytes `stats` reports. */
  readonly entry_size_bytes: number;
  readonly attachment_count: number;
  readonly attachment_size_bytes: number;
  readonly folders: readonly SnapshotFolderTotals[];
  /**
   * Hashed IDs of the manifest's distinct entries, 16 characters each, concatenated. A stored row
   * carries them only when it was written before #921; a row built from a manifest carries them
   * until the summary write moves them into the snapshot's ID-set object.
   */
  readonly object_ids?: string | undefined;
  /** Hashed IDs of the messages the snapshot's run recorded as removed, in the same encoding. */
  readonly removed_ids?: string | undefined;
  /** The folders those IDs belong to; present only on a row just built from its manifest. */
  readonly placement?: OutlookIdPlacement | undefined;
}

/** Consecutive hashed IDs of one folder. */
export interface HashedFolderRun {
  readonly count: number;
  /** The folder's hashed ID. */
  readonly folder?: string | undefined;
}

/**
 * Which folder each hashed ID of a snapshot belongs to, so a count applies removals the way the
 * merged chain does (issue #1156). A run covers consecutive IDs of the list it describes.
 */
export interface OutlookIdPlacement {
  /**
   * The folder of each of `object_ids`. A run without a folder holds messages any removal hides,
   * because their folder is unknown or was not read to its end.
   */
  readonly object_runs: readonly HashedFolderRun[];
  /** The folder each of `removed_ids` left. A run without a folder covers the whole mailbox. */
  readonly removed_runs: readonly HashedFolderRun[];
  /** Hashed IDs a second folder reported gone in the same run, and those folders. */
  readonly repeated_removed_ids: string;
  readonly repeated_removed_runs: readonly HashedFolderRun[];
}

/**
 * The hashed IDs one Outlook snapshot adds and removes: all a merged message count needs from it.
 * Stored once per snapshot in its own encrypted object, never in the summary index (#921).
 */
export interface OutlookSnapshotIdSets {
  readonly object_ids: string;
  readonly removed_ids: string;
  /** Absent on ID sets written before #1156, whose removals hide a message in every folder. */
  readonly placement?: OutlookIdPlacement | undefined;
}

/** An Outlook snapshot as the mailbox's summary index records it. */
export interface OutlookSnapshotSummary extends SnapshotSummary {
  readonly owner_id: string;
  readonly owner_email?: string | undefined;
  readonly owner_display_name?: string | undefined;
  readonly mailbox_purpose?: MailboxPurpose | undefined;
  /** The manifest's `total_objects` high-water mark. */
  readonly total_objects: number;
  /** Message IDs the run recorded as removed. */
  readonly removed_count: number;
  /** The Object Lock retention the manifest was written with, when it had one. */
  readonly object_lock?: ManifestObjectLockEffectivePolicy | undefined;
  /** Absent on rows written before #726; readers then decrypt the manifest for these figures. */
  readonly aggregates?: OutlookSnapshotAggregates | undefined;
  /**
   * Messages the chain this snapshot heads holds: the snapshot plus every older one, merged as
   * `verify`, `restore -s` and `save -s` read them. Absent on rows written before #921; readers
   * then compute it from the rows' hashed IDs.
   */
  readonly chain_object_count?: number | undefined;
}

/** A OneDrive snapshot as the owner's summary index records it. */
export interface OneDriveSnapshotSummary extends SnapshotSummary {
  readonly owner_id: string;
  readonly owner_email?: string | undefined;
  readonly owner_display_name?: string | undefined;
  readonly total_files: number;
  /**
   * The Object Lock retention the manifest was written with, when it had one. Absent on rows of
   * manifests written without retention or before 7.3.0 (#975).
   */
  readonly object_lock?: ManifestObjectLockEffectivePolicy | undefined;
}

/** A SharePoint snapshot as the site's summary index records it. */
export interface SharePointSnapshotSummary extends SnapshotSummary {
  readonly site_id: string;
  readonly site_url?: string | undefined;
  readonly site_display_name?: string | undefined;
  readonly total_files: number;
  /**
   * The Object Lock retention the manifest was written with, when it had one. Absent on rows of
   * manifests written without retention or before 7.3.0 (#975).
   */
  readonly object_lock?: ManifestObjectLockEffectivePolicy | undefined;
}

/** A contacts snapshot as the mailbox summary index records it (#727). */
export interface ContactsSnapshotSummary extends SnapshotSummary {
  readonly mailbox_id: string;
  /** The manifest's `total_contacts` count. */
  readonly total_contacts: number;
  /**
   * The Object Lock retention the manifest was written with, when it had one. Absent on rows of
   * manifests written without retention or by 7.3.0 and earlier (#987).
   */
  readonly object_lock?: ManifestObjectLockEffectivePolicy | undefined;
}

/** A calendar snapshot as the mailbox summary index records it (#727). */
export interface CalendarSnapshotSummary extends SnapshotSummary {
  readonly mailbox_id: string;
  /** The manifest's `total_events` count. */
  readonly total_events: number;
  /**
   * The Object Lock retention the manifest was written with, when it had one. Absent on rows of
   * manifests written without retention or by 7.3.0 and earlier (#987).
   */
  readonly object_lock?: ManifestObjectLockEffectivePolicy | undefined;
}
