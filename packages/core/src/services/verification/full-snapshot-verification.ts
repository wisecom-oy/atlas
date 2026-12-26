import type {
  TenantContext,
  TenantContextFactory,
  VerificationFailure,
  VerificationOptions,
  VerificationResult,
} from '@wisecom/atlas-types';
import { NotFoundError } from '@wisecom/atlas-types';
import { compute_content_digests } from '@/services/shared/stored-objects/content-digests';
import { read_decrypted_content } from '@/services/shared/stored-objects/verified-content-read';
import { ConcurrencySemaphore } from '@/services/shared/concurrency-semaphore';
import { normalize_owner_id } from '@/services/shared/identifier-normalization';
import {
  begin_operation_progress,
  emit_operation_progress,
  finish_operation_progress,
} from '@/services/shared/run-lifecycle/operation-progress';
import type { FullSnapshotWorkload } from '@/services/shared/full-snapshot/full-snapshot-manifest-store';
import {
  StoredObjectChecker,
  type StoredObjectStatus,
} from '@/services/verification/stored-object-checker';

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
  readonly status: StoredObjectStatus;
}

/**
 * Verifies a full snapshot's stored objects against the checksums in its manifest. Fast mode
 * confirms each object exists; full mode decrypts it and recomputes the plaintext SHA-256. An object
 * storage cannot return fails alone; a storage that is down ends the verification with its error.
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
  const checker = new StoredObjectChecker(ctx);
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
        const status = await checker.check(check.key, () =>
          object_status(ctx, check, options.fast === true),
        );
        processed += 1;
        emit_operation_progress(options, {
          operation: 'verify',
          workload: target.workload,
          phase: 'processing',
          processed,
          total: checks.length,
        });
        return { key: check.key, status };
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
  const failures = checked.flatMap(({ key, status }): VerificationFailure[] =>
    status === 'intact' ? [] : [{ id: key, reason: status }],
  );
  return {
    snapshot_id,
    total_checked: checked.length,
    passed: checked.length - failures.length,
    failed: failures.map((failure) => failure.id),
    failures,
    interrupted,
    unverifiable: [],
    manifests_in_chain: 1,
  };
}

/**
 * Fast mode confirms the object exists. Full mode decrypts it and recomputes the plaintext
 * SHA-256. A failed read throws, and the checker decides what it says about the object.
 */
async function object_status(
  ctx: TenantContext,
  check: StoredObjectCheck,
  fast: boolean,
): Promise<StoredObjectStatus> {
  if (fast) return (await ctx.storage.exists(check.key)) ? 'intact' : 'absent';
  const plaintext = await read_decrypted_content(ctx, check.key);
  const matches = compute_content_digests(ctx, plaintext).checksum === check.checksum;
  return matches ? 'intact' : 'damaged';
}
