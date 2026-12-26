import { compute_content_digests } from '@wisecom/atlas-core/services/shared/stored-objects/content-digests';
import { read_decrypted_content } from '@wisecom/atlas-core/services/shared/stored-objects/verified-content-read';
import {
  type StoredObjectChecker,
  type StoredObjectStatus,
} from '@wisecom/atlas-core/services/verification/stored-object-checker';
import { emit_operation_progress } from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import { UnsupportedFormatVersionError } from '@wisecom/atlas-types';
import type {
  TeamsChannelShard,
  TeamsChannelShardRepository,
  TeamsStoredBlobRef,
  TenantContext,
  VerificationOptions,
} from '@wisecom/atlas-types';

/** What a check found at one storage key. */
export type StorageKeyStatus = StoredObjectStatus | 'unsupported';

/** Counts checked keys and collects the ones that were absent, failed, or unsupported. */
export class IntegrityTally {
  checked = 0;
  readonly missing_storage_keys: string[] = [];
  /** Damaged and unreadable objects. */
  readonly failed_storage_keys: string[] = [];
  readonly unreadable_storage_keys: string[] = [];
  readonly unsupported_storage_keys: string[] = [];

  /** Records one checked key under its status. */
  record(storage_key: string, status: StorageKeyStatus): void {
    this.checked++;
    if (status === 'absent') this.missing_storage_keys.push(storage_key);
    if (status === 'damaged' || status === 'unreadable') this.failed_storage_keys.push(storage_key);
    if (status === 'unreadable') this.unreadable_storage_keys.push(storage_key);
    if (status === 'unsupported') this.unsupported_storage_keys.push(storage_key);
  }
}

/**
 * Status of one blob. `fast` checks only existence. Otherwise the object is downloaded, decrypted,
 * and hashed against its recorded size and SHA-256 checksum. A failed read throws, and the checker
 * decides what it says about the blob.
 */
async function blob_status(
  ctx: TenantContext,
  ref: TeamsStoredBlobRef,
  fast: boolean,
): Promise<StoredObjectStatus> {
  if (fast) return (await ctx.storage.exists(ref.storage_key)) ? 'intact' : 'absent';
  const plaintext = await read_decrypted_content(ctx, ref.storage_key);
  const intact =
    plaintext.length === ref.size_bytes &&
    compute_content_digests(ctx, plaintext).checksum === ref.checksum;
  return intact ? 'intact' : 'damaged';
}

/**
 * Checks the message, hosted, and kept blobs of a list of threads, in order. Stops early when
 * interrupted and reports whether it did.
 */
export async function check_message_blobs(
  ctx: TenantContext,
  checker: StoredObjectChecker,
  refs: TeamsStoredBlobRef[],
  options: VerificationOptions,
  tally: IntegrityTally,
): Promise<boolean> {
  for (const ref of refs) {
    if (options.should_interrupt?.() === true) return true;
    const status = await checker.check(ref.storage_key, () =>
      blob_status(ctx, ref, options.fast === true),
    );
    tally.record(ref.storage_key, status);
    emit_progress(options, tally.checked, refs.length);
  }
  return false;
}

/**
 * Loads each channel shard in order and returns the ones that load, so their threads can be
 * checked. A shard is intact when it exists, decrypts, has a readable format version, and
 * names the content it was read from. A shard in a newer format is unsupported, not failed.
 * Stops early when interrupted.
 */
export async function check_channel_shards(
  ctx: TenantContext,
  checker: StoredObjectChecker,
  shards: TeamsChannelShardRepository,
  shard_keys: string[],
  options: VerificationOptions,
  tally: IntegrityTally,
): Promise<{ loaded: TeamsChannelShard[]; interrupted: boolean }> {
  const loaded: TeamsChannelShard[] = [];
  for (const key of shard_keys) {
    if (options.should_interrupt?.() === true) return { loaded, interrupted: true };
    const shard = await load_shard_status(ctx, checker, shards, key, tally);
    if (shard) loaded.push(shard);
    emit_progress(options, tally.checked, shard_keys.length);
  }
  return { loaded, interrupted: false };
}

/** Loads one shard and records its status. Returns the shard only when it is intact. */
async function load_shard_status(
  ctx: TenantContext,
  checker: StoredObjectChecker,
  shards: TeamsChannelShardRepository,
  key: string,
  tally: IntegrityTally,
): Promise<TeamsChannelShard | undefined> {
  let shard: TeamsChannelShard | undefined;
  let unsupported = false;
  const status = await checker.check(key, async () => {
    if (!(await ctx.storage.exists(key))) return 'absent';
    try {
      shard = await shards.load(ctx, key);
    } catch (err) {
      // The checker counts a newer format as damage; a shard keeps it apart.
      if (!(err instanceof UnsupportedFormatVersionError)) throw err;
      unsupported = true;
    }
    return 'intact';
  });
  tally.record(key, unsupported ? 'unsupported' : status);
  return shard;
}

/** Emits one processing progress tick. */
function emit_progress(options: VerificationOptions, processed: number, total: number): void {
  emit_operation_progress(options, {
    operation: 'verify',
    workload: 'teams',
    phase: 'processing',
    processed,
    total,
  });
}
