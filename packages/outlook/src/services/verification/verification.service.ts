import { inject, injectable } from 'inversify';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { TenantContextFactory, TenantContext } from '@wisecom/atlas-types';
import type { ManifestRepository } from '@wisecom/atlas-types';
import type { ManifestEntry } from '@wisecom/atlas-types';
import type {
  VerificationFailure,
  VerificationOptions,
  VerificationResult,
  VerificationUseCase,
} from '@wisecom/atlas-types';
import { TENANT_CONTEXT_FACTORY_TOKEN, MANIFEST_REPOSITORY_TOKEN } from '@wisecom/atlas-types';
import { fold_snapshot_chain } from '@/services/shared/manifest-chain';
import { attachment_content_state } from '@/services/shared/attachment-content-state';
import { ConcurrencySemaphore } from '@wisecom/atlas-core/services/shared/concurrency-semaphore';
import { read_decrypted_content } from '@wisecom/atlas-core/services/shared/stored-objects/verified-content-read';
import {
  StoredObjectChecker,
  type StoredObjectStatus,
} from '@wisecom/atlas-core/services/verification/stored-object-checker';
import {
  begin_operation_progress,
  emit_operation_progress,
  finish_operation_progress,
} from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';

// S3 handles this easily; Graph limits don't apply -- verify never touches Graph.
// ponytail: fixed constant, make configurable only if a backend ever chokes.
const VERIFY_CONCURRENCY = 16;

/** A single verifiable object: a message blob or an attachment blob. */
interface CheckItem {
  /** Operator-facing identifier: object_id, or object_id/attachment_id. */
  readonly id: string;
  readonly storage_key: string;
  readonly checksum: string;
}

@injectable()
export class VerificationService implements VerificationUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(MANIFEST_REPOSITORY_TOKEN) private readonly _manifests: ManifestRepository,
  ) {}

  /**
   * Verifies the full restorable state of a snapshot, not just its delta:
   *   1. Resolves the merged entry set across the snapshot's manifest chain
   *      (same routine restore uses, so the two views cannot drift).
   *   2. Checks every referenced object -- message blobs and attachments.
   * Full mode downloads, decrypts, and re-hashes each object; fast mode only
   * checks existence. Entries whose content was not stored (a message with
   * no storage_key, or an attachment whose content is missing) are reported
   * as unverifiable; an empty attachment passes. An object storage cannot return
   * fails alone; a storage that is down ends the verification with its error.
   */
  async verify_snapshot_integrity(
    tenant_id: string,
    snapshot_id: string,
    options: VerificationOptions = {},
  ): Promise<VerificationResult> {
    if (begin_operation_progress(options, 'verify', 'outlook')) {
      finish_operation_progress(options, 'verify', 'outlook', 0, 0);
      return {
        snapshot_id,
        total_checked: 0,
        passed: 0,
        failed: [],
        failures: [],
        unverifiable: [],
        interrupted: true,
        manifests_in_chain: 0,
      };
    }
    const ctx = await this._tenant_factory.create_readonly(tenant_id);
    try {
      const { entries, manifest_count, chain_report } = await fold_snapshot_chain(
        this._manifests,
        ctx,
        snapshot_id,
      );
      const { items, unverifiable } = collect_check_items(entries);
      emit_operation_progress(options, {
        operation: 'verify',
        workload: 'outlook',
        phase: 'processing',
        processed: 0,
        total: items.length,
      });
      const { failures, checked } = await this.check_all_items(ctx, items, options);
      const interrupted = finish_operation_progress(
        options,
        'verify',
        'outlook',
        checked,
        items.length,
        checked < items.length,
      );
      return {
        snapshot_id,
        total_checked: checked,
        passed: checked - failures.length,
        failed: failures.map((failure) => failure.id),
        failures,
        unverifiable,
        interrupted,
        manifests_in_chain: manifest_count,
        ...chain_report,
      };
    } finally {
      ctx.destroy();
    }
  }

  /**
   * Checks every item with bounded concurrency and returns the ones
   * that failed verification, in manifest order. Verification is
   * embarrassingly parallel S3 reads; serial awaits would leave the process
   * idle most of the run (measured 49% idle against localhost MinIO --
   * far worse over real S3 latency).
   */
  private async check_all_items(
    ctx: TenantContext,
    items: CheckItem[],
    options: VerificationOptions,
  ): Promise<{ failures: VerificationFailure[]; checked: number }> {
    const semaphore = new ConcurrencySemaphore(VERIFY_CONCURRENCY);
    const checker = new StoredObjectChecker(ctx);
    let checked = 0;
    const statuses = await Promise.all(
      items.map(async (item) => {
        await semaphore.acquire();
        try {
          if (options.should_interrupt?.() === true) return undefined;
          const status = await checker.check(item.id, () =>
            this.item_status(ctx, item, options.fast === true),
          );
          checked++;
          emit_operation_progress(options, {
            operation: 'verify',
            workload: 'outlook',
            phase: 'processing',
            processed: checked,
            total: items.length,
            current: item.id,
          });
          return status;
        } finally {
          semaphore.release();
        }
      }),
    );
    return {
      failures: items.flatMap((item, i): VerificationFailure[] => {
        const status = statuses[i];
        return status === undefined || status === 'intact' ? [] : [{ id: item.id, reason: status }];
      }),
      checked,
    };
  }

  /**
   * Confirms that one object exists, or in full mode downloads, decrypts, and hashes it. A failed
   * read throws, and the checker decides what it says about the object.
   */
  private async item_status(
    ctx: TenantContext,
    item: CheckItem,
    fast: boolean,
  ): Promise<StoredObjectStatus> {
    if (fast) return (await ctx.storage.exists(item.storage_key)) ? 'intact' : 'absent';
    const plaintext = await read_decrypted_content(ctx, item.storage_key);
    return is_checksum_mismatch(compute_sha256(plaintext), item.checksum) ? 'damaged' : 'intact';
  }
}

/**
 * Flattens manifest entries into verifiable objects (message blob plus each
 * attachment), separating out entries whose content was never stored. An
 * empty attachment is neither: it has no blob and needs none.
 */
function collect_check_items(entries: ManifestEntry[]): {
  items: CheckItem[];
  unverifiable: string[];
} {
  const items: CheckItem[] = [];
  const unverifiable: string[] = [];

  for (const entry of entries) {
    if (entry.storage_key === '') {
      unverifiable.push(entry.object_id);
    } else {
      items.push({ id: entry.object_id, storage_key: entry.storage_key, checksum: entry.checksum });
    }

    for (const att of entry.attachments ?? []) {
      const att_id = `${entry.object_id}/${att.attachment_id}`;
      const state = attachment_content_state(att);
      // An empty attachment has nothing to check and is complete as recorded (issue #1073).
      if (state === 'missing') unverifiable.push(att_id);
      if (state === 'stored') {
        items.push({ id: att_id, storage_key: att.storage_key, checksum: att.checksum });
      }
    }
  }

  return { items, unverifiable };
}

/** Returns the SHA-256 hex digest of the given buffer. */
function compute_sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Compares checksums in constant time when lengths match.
 * Returns true for any mismatch or malformed length.
 */
function is_checksum_mismatch(actual_checksum: string, expected_checksum: string): boolean {
  if (actual_checksum.length !== expected_checksum.length) {
    return true;
  }

  const actual = Buffer.from(actual_checksum, 'utf8');
  const expected = Buffer.from(expected_checksum, 'utf8');
  return !timingSafeEqual(actual, expected);
}
