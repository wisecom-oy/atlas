import type { SnapshotChainLink } from '@/domain/shared/snapshot-chain';
import type { ExcludedFolder, MailFolder } from '@/ports/outlook/connector.port';

/** Mailbox purpose from Graph mailboxSettings.userPurpose. 'shared' identifies shared mailboxes. */
export type MailboxPurpose = 'user' | 'linked' | 'shared' | 'room' | 'equipment' | 'others';

export type ManifestObjectLockMode = 'GOVERNANCE' | 'COMPLIANCE';

export interface ManifestObjectLockRequestedPolicy {
  readonly mode?: ManifestObjectLockMode | undefined;
  readonly retention_days?: number | undefined;
}

export interface ManifestObjectLockEffectivePolicy {
  readonly mode?: ManifestObjectLockMode | undefined;
  readonly retain_until?: string | undefined;
}

export interface ManifestObjectLockPolicy {
  readonly requested: ManifestObjectLockRequestedPolicy;
  readonly effective: ManifestObjectLockEffectivePolicy;
}

/** Consecutive entries of `removed_object_ids` with the same scope. */
export interface RemovedObjectRun {
  readonly count: number;
  /**
   * The folder the messages are gone from. They may live on in another folder, so the removal
   * hides only entries of this one. Absent when the messages are gone from the whole mailbox.
   */
  readonly folder_id?: string | undefined;
}

/** Messages that left a folder whose removal of them no manifest has recorded yet. */
export interface AwaitedFolderRemovals {
  readonly folder_id: string;
  readonly object_ids: readonly string[];
}

/**
 * What a prune's baseline keeps from the manifests it replaces about messages whose move or
 * capture was only half recorded, so newer snapshots still read the same (issue #1156).
 */
export interface OpenMessageLocations {
  /** Entries captured by a run that did not save their folder's delta link. */
  readonly unfinished_object_ids: readonly string[];
  /** Entries whose earlier folder has not reported them gone yet. */
  readonly awaited_removals: readonly AwaitedFolderRemovals[];
}

export interface Manifest extends SnapshotChainLink {
  readonly id: string;
  readonly tenant_id: string;
  /** Entra object ID (UUID) of the mailbox owner; used as the storage partition key. */
  readonly owner_id: string;
  /** Mailbox address at backup time; display metadata only, never part of a storage key. */
  readonly owner_email?: string;
  /** Mailbox display name at backup time; display metadata only. */
  readonly owner_display_name?: string;
  /** Graph mailboxSettings.userPurpose at backup time; 'shared' = shared mailbox. Absent on pre-feature manifests or when the lookup failed. */
  readonly mailbox_purpose?: MailboxPurpose;
  readonly snapshot_id: string;
  readonly created_at: Date;
  /**
   * High-water mark: the largest entry count any run of this mailbox stored. Never decreases, so
   * the stale-delta safeguard can tell an unchanged mailbox from one never backed up.
   */
  readonly total_objects: number;
  readonly total_size_bytes: number;
  /** Maps folder_id -> full @odata.deltaLink URL for the next incremental sync. */
  readonly delta_links: Record<string, string>;
  /**
   * ID format the delta links and entry IDs were captured with. Absent means
   * legacy mutable IDs — the next sync must restart full (issue #48).
   */
  readonly id_format?: 'immutable' | undefined;
  readonly object_lock?: ManifestObjectLockPolicy;
  /**
   * Folders this run did not capture, with why. Absent means nothing was
   * excluded, or the manifest predates the field; a backup should be able to
   * answer "was folder X captured?" without knowing which flags were passed.
   */
  readonly excluded_folders?: ExcludedFolder[];
  /**
   * Folders this run selected for capture, with path and well-known role, so
   * a snapshot can be browsed by folder without the live mailbox. An
   * incremental manifest lists this run's folders; entries carried from older
   * snapshots may name a folder only an older manifest lists. Absent on
   * manifests written before the field.
   */
  readonly folders?: MailFolder[] | undefined;
  /**
   * Message IDs the run's delta reported as deleted or moved out of a folder. In a snapshot chain
   * they hide the same IDs in older manifests, so a message deleted before this snapshot is not
   * restored from it (issue #512). Recorded only by a run that finished every folder without a
   * folder filter; absent otherwise and on older manifests.
   */
  readonly removed_object_ids?: string[] | undefined;
  /**
   * What each removal covers, as consecutive runs from the start of `removed_object_ids`. An ID
   * past the last run was recorded before the field existed, so its folder is unknown (issue
   * #1156).
   */
  readonly removed_object_runs?: RemovedObjectRun[] | undefined;
  /**
   * Folders with entries here whose new delta link the run did not save, because the folder or the
   * run did not finish. The next run lists their changes again, so one of these entries that is not
   * listed then has left the folder without a removal being reported. Empty when every link was
   * saved; absent on manifests written before the field (issue #1156).
   */
  readonly unfinished_folder_ids?: string[] | undefined;
  /**
   * Set on a manifest that others were folded into: the baseline a prune writes, and the manifest
   * of a full run that carried older messages over. It also marks that manifest: it holds
   * everything older ones did, so a reader needs none behind it.
   */
  readonly open_locations?: OpenMessageLocations | undefined;
  /**
   * The entries a full run repeated from older snapshots because it could not list or store them.
   * The next run compares them with that full read, which did not show them (issue #1217).
   */
  readonly carried_object_ids?: string[] | undefined;
  readonly entries: ManifestEntry[];
}

/** A mail address as Graph `emailAddress` reports it. */
export interface MailAddress {
  readonly name?: string | undefined;
  readonly address: string;
}

export interface AttachmentEntry {
  readonly attachment_id: string;
  readonly name: string;
  readonly content_type: string;
  readonly size_bytes: number;
  readonly storage_key: string;
  readonly checksum: string;
  readonly is_inline: boolean;
  readonly content_id?: string;
  /**
   * True when the backup recorded the attachment but could not capture its content, such as an
   * attachment type Graph added after this version (issue #1073). Absent on every other entry and
   * on manifests written before the field; an older entry with no `storage_key` and a
   * `size_bytes` above 0 reads as missing content too.
   */
  readonly content_missing?: boolean | undefined;
}

/** A MAPI single-value extended property in Graph's `{ id, value }` shape. */
export interface ExtendedProperty {
  readonly id: string;
  readonly value: string;
}

/** A wall-clock time and the Windows or IANA time zone it is in, as Graph `dateTimeTimeZone`. */
export interface ZonedDateTime {
  readonly date_time: string;
  readonly time_zone: string;
}

/**
 * An Outlook follow-up flag that is set or completed, from Graph `flag`. A message that is not
 * flagged has no flag recorded.
 */
export interface FollowUpFlag {
  readonly status: 'flagged' | 'complete';
  readonly start?: ZonedDateTime | undefined;
  readonly due?: ZonedDateTime | undefined;
  readonly completed?: ZonedDateTime | undefined;
}

export interface ManifestEntry {
  readonly object_id: string;
  readonly storage_key: string;
  readonly checksum: string;
  readonly size_bytes: number;
  readonly subject?: string;
  readonly folder_id?: string;
  /**
   * Graph `from`, the sender Outlook shows, including for delegated and
   * send-as mail. Absent when Graph reports none (drafts, some system items)
   * and on entries written before the field existed.
   */
  readonly from?: MailAddress | undefined;
  /**
   * File attachments stored as separate content-addressed objects. Only JSON
   * entries carry these; MIME entries embed their attachments in the blob.
   */
  readonly attachments?: AttachmentEntry[];
  /**
   * Format of the stored blob. 'mime' means the RFC 5322 MIME Graph returned
   * from /$value, byte-for-byte as it transited SMTP. Absent means the legacy
   * Graph JSON payload, which is a lossy reconstruction (issue #50).
   */
  readonly payload_format?: 'mime' | undefined;
  /**
   * The Graph error code with which Exchange refused this message's MIME for good, such as
   * `ErrorMimeContentConversionFailed`. The blob is the JSON payload instead. Absent when MIME was
   * captured, and when Graph had no MIME for the item at all (a 4xx) (issue #812).
   */
  readonly mime_unavailable?: string | undefined;
  /**
   * ISO 8601 receive timestamp. Recorded for MIME entries, which have no JSON
   * payload to read `receivedDateTime` from.
   */
  readonly received_at?: string | undefined;
  /**
   * Captured from the Recoverable Items subtree rather than the visible
   * mailbox. Marked on the entry, not inferred from the folder path, because a
   * user folder can be named anything and this decides whether a restore
   * writes the item back (issue #141).
   */
  readonly recoverable_items?: boolean | undefined;
  /**
   * Outlook reaction properties (`OwnerReactionType`, `ReactionsSummary`, `MapiReactionsBlob`)
   * as Graph returned them. Neither MIME nor the delta payload carries them, so they are fetched
   * separately and written back on restore. Absent when the message has no reactions (issue #481).
   */
  readonly reaction_properties?: readonly ExtendedProperty[] | undefined;
  /**
   * The follow-up flag with its dates, from the delta item. The MIME carries at most an
   * `X-Message-Flag` header, so a MIME entry would otherwise restore unflagged. Absent when the
   * message is not flagged and on entries written before the field (issue #579).
   */
  readonly flag?: FollowUpFlag | undefined;
  /**
   * The renew-time properties (`SystemTime 0x0F02` and `SystemTime 0x0F01`) Outlook moves to a
   * far-future date to pin a message. Recorded only when the message carries a renew time, which
   * an unpinned message does not, and written back on restore (issue #579).
   */
  readonly pin_properties?: readonly ExtendedProperty[] | undefined;
}

/**
 * A mailbox's folder delta links, kept outside the snapshot manifests.
 *
 * Manifests carried these until v5.1.0, which meant a run that changed nothing still had to
 * write a whole snapshot object to record where each folder's delta stopped, so a quiet mailbox
 * grew one manifest per run forever. A snapshot is immutable once written, so rewriting the head
 * was not an option: the links moved to a cursor the run overwrites, the way the drive providers
 * have always done it (issue #370).
 */
export interface MailboxDeltaCursor {
  readonly owner_id: string;
  /** Delta link per Graph folder id, for folders whose last pass completed. */
  readonly delta_links: Record<string, string>;
  readonly updated_at: string;
  /**
   * The head snapshot when the cursor was saved. The links are resumed only while it is still the
   * newest readable manifest (issues #703, #704). Absent on cursors written before 7.0.
   */
  readonly snapshot_id?: string;
  /**
   * Folders read in full by a run that could not record removals, and when (ISO). A message an
   * older snapshot holds there, and no later one, has left the folder. The next run that captures
   * every folder records it as removed and clears this (issue #1165).
   */
  readonly uncompared_full_reads?: Readonly<Record<string, string>> | undefined;
}
