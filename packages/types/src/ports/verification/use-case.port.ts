import type { OperationControlOptions } from '@/ports/atlas/progress-event.port';
import type { ChainReadReport } from '@/ports/shared/chain-read.port';

export interface VerificationOptions extends OperationControlOptions {
  /**
   * Existence-only verification: batched HeadObject on every referenced key
   * instead of download + decrypt + hash. Catches deleted/missing objects at
   * near-zero bandwidth; use full mode for scheduled deep verification.
   */
  readonly fast?: boolean;
}

/**
 * Why an object failed verification.
 *
 * - `absent`: storage reports that the object does not exist.
 * - `damaged`: the object does not decrypt, or does not match the checksum recorded at backup.
 * - `unreadable`: storage kept refusing or failing this object while it still answered other
 *   reads. The stored copy may be intact.
 */
export type VerificationFailureReason = 'absent' | 'damaged' | 'unreadable';

/** One object that failed verification. */
export interface VerificationFailure {
  /** The identifier the result's list of failed objects carries. */
  readonly id: string;
  readonly reason: VerificationFailureReason;
}

export interface VerificationResult extends Pick<ChainReadReport, 'chain_unverified'> {
  readonly snapshot_id: string;
  readonly total_checked: number;
  readonly passed: number;
  /** Every object that failed, whatever the reason. */
  readonly failed: string[];
  /** The objects in `failed` with the reason for each. Atlas always sets it. */
  readonly failures?: VerificationFailure[] | undefined;
  readonly interrupted: boolean;
  /**
   * Objects that can never be verified because their content was not stored,
   * such as an attachment the backup could not capture. These count against
   * restorability but are reported separately from corruption. An Outlook
   * attachment that is genuinely empty is not listed.
   */
  readonly unverifiable: string[];
  /** Number of delta manifests in the merged chain this verification covered. */
  readonly manifests_in_chain: number;
}

export interface VerificationUseCase {
  /**
   * Verifies the full restorable state of a snapshot: resolves the merged
   * entry set across the snapshot's manifest chain (the same view restore
   * uses) and checks every referenced object -- message blobs and
   * attachments.
   */
  verify_snapshot_integrity(
    tenant_id: string,
    snapshot_id: string,
    options?: VerificationOptions,
  ): Promise<VerificationResult>;
}
