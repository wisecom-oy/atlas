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

export interface VerificationResult extends Pick<ChainReadReport, 'chain_unverified'> {
  readonly snapshot_id: string;
  readonly total_checked: number;
  readonly passed: number;
  readonly failed: string[];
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
