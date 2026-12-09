import type {
  TenantContext,
  TenantContextFactory,
  VerificationOptions,
  VerificationResult,
} from '@wisecom/atlas-types';
import { NotFoundError } from '@wisecom/atlas-types';
import { is_absent_object_error } from '@/services/shared/error-classification/absent-object';
import { compute_content_digests } from '@/services/shared/stored-objects/content-digests';
import { ConcurrencySemaphore } from '@/services/shared/concurrency-semaphore';
import { normalize_owner_id } from '@/services/shared/identifier-normalization';
import {
  begin_operation_progress,
  emit_operation_progress,
  finish_operation_progress,
} from '@/services/shared/run-lifecycle/operation-progress';
import type { FullSnapshotWorkload } from '@/services/shared/full-snapshot/full-snapshot-manifest-store';

/** One stored object a manifest entry references, with the checksum recorded at backup. */
export interface StoredObjectCheck {
  readonly key: string;
  readonly checksum: string;
}

/**
 * How one mailbox workload's full snapshots are verified. Contacts and Calendar differ in names and
 * in the objects each entry references.
 */
export interface FullSnapshotVerificationTarget<E> {
  /** The workload, as progress events and the not-found message name it. */
  readonly workload: FullSnapshotWorkload;
  /** Loads the snapshot's manifest; `undefined` when the mailbox has no such snapshot. */
  readonly find_manifest: (
    ctx: TenantContext,
    mailbox_id: string,
    snapshot_id: string,
  ) => Promise<{ readonly entries: readonly E[] } | undefined>;
  /** Every stored object one entry references: its body and any attachments or photo. */
  readonly objects_of: (entry: E) => StoredObjectCheck[];
}

/** Stored objects one full-snapshot verification checks at once. */
const VERIFY_OBJECT_CONCURRENCY = 4;

interface CheckedObject {
  readonly key: string;
  readonly intact: boolean;
}

/**
 * Verifies a full snapshot's stored objects against the checksums in its manifest. Fast mode
 * confirms each object exists; full mode decrypts it and recomputes the plaintext SHA-256.
 */
export async function verify_full_snapshot<E>(
  tenant_factory: TenantContextFactory,
  target: FullSnapshotVerificationTarget<E>,
  tenant_id: string,
  mailbox_id: string,
  snapshot_id: string,
  options: VerificationOptions = {},
): Promise<VerificationResult> {
  const mailbox = normalize_owner_id(mailbox_id);
  if (begin_operation_progress(options, 'verify', target.workload)) {
    finish_operation_progress(options, 'verify', target.workload, 0, 0);
    return verification_result(snapshot_id, [], true);
  }

  const tenant_ctx = await tenant_factory.create_readonly(tenant_id);
  try {
    const manifest = await target.find_manifest(tenant_ctx, mailbox, snapshot_id);
    if (manifest === undefined) {
      throw new NotFoundError(
        `No ${target.workload} snapshot ${snapshot_id} found for this mailbox`,
      );
    }
    const checks = manifest.entries.flatMap(target.objects_of);
    return await check_all_objects(tenant_ctx, target, checks, snapshot_id, options);
  } finally {
    tenant_ctx.destroy();
  }
}

async function check_all_objects<E>(
  ctx: TenantContext,
  target: FullSnapshotVerificationTarget<E>,
  checks: readonly StoredObjectCheck[],
  snapshot_id: string,
  options: VerificationOptions,
): Promise<VerificationResult> {
  const semaphore = new ConcurrencySemaphore(VERIFY_OBJECT_CONCURRENCY);
  let processed = 0;
  let interrupted = false;

  const outcomes = await Promise.all(
    checks.map(async (check): Promise<CheckedObject | undefined> => {
      await semaphore.acquire();
      try {
        if (options.should_interrupt?.() === true || options.abort_signal?.aborted === true) {
          interrupted = true;
          return undefined;
        }
        const intact = await object_intact(ctx, check, options.fast === true);
        processed += 1;
        emit_operation_progress(options, {
          operation: 'verify',
          workload: target.workload,
          phase: 'processing',
          processed,
          total: checks.length,
        });
        return { key: check.key, intact };
      } finally {
        semaphore.release();
      }
    }),
  );

  const checked = outcomes.filter((outcome): outcome is CheckedObject => outcome !== undefined);
  const final_interrupted = finish_operation_progress(
    options,
    'verify',
    target.workload,
    processed,
    checks.length,
    interrupted,
  );
  return verification_result(snapshot_id, checked, final_interrupted);
}

function verification_result(
  snapshot_id: string,
  checked: readonly CheckedObject[],
  interrupted: boolean,
): VerificationResult {
  const failed = checked.filter((outcome) => !outcome.intact).map((outcome) => outcome.key);
  return {
    snapshot_id,
    total_checked: checked.length,
    passed: checked.length - failed.length,
    failed,
    interrupted,
    unverifiable: [],
    manifests_in_chain: 1,
  };
}

/** The stored ciphertext, or undefined when the bucket reports the key absent. Other storage errors propagate. */
async function read_stored_object(ctx: TenantContext, key: string): Promise<Buffer | undefined> {
  try {
    return await ctx.storage.get(key);
  } catch (err) {
    if (is_absent_object_error(err)) return undefined;
    throw err;
  }
}

/**
 * Whether the ciphertext decrypts and hashes to the recorded checksum. A failed GCM tag or a
 * truncated payload is a damaged object, not a run error: decryption is local, so its failure
 * describes this object alone. A wrong passphrase never reaches here, it fails the DEK unwrap
 * when the tenant context is created.
 */
function decrypts_to_checksum(
  ctx: TenantContext,
  ciphertext: Buffer,
  check: StoredObjectCheck,
): boolean {
  let plaintext: Buffer;
  try {
    plaintext = ctx.decrypt(ciphertext, check.key);
  } catch {
    return false;
  }
  return compute_content_digests(ctx, plaintext).checksum === check.checksum;
}

/**
 * Fast mode confirms the object exists. Full mode decrypts it and recomputes the plaintext
 * SHA-256. An absent, undecryptable, or mismatched object is a failed check; other storage
 * errors propagate.
 */
async function object_intact(
  ctx: TenantContext,
  check: StoredObjectCheck,
  fast: boolean,
): Promise<boolean> {
  if (fast) return ctx.storage.exists(check.key);
  const ciphertext = await read_stored_object(ctx, check.key);
  if (ciphertext === undefined) return false;
  return decrypts_to_checksum(ctx, ciphertext, check);
}
