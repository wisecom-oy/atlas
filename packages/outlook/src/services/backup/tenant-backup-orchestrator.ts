/**
 * Orchestrates parallel backup of all licensed and shared mailboxes in a tenant.
 * Unlicensed non-shared users are skipped -- Graph rejects their mail endpoints.
 * Shared mailboxes are detected via mailboxSettings.userPurpose during discovery.
 * CLI-only -- not wired into the SDK adapter.
 */

import { inject, injectable } from 'inversify';
import type {
  MailboxDiscoveryService,
  ManifestRepository,
  TenantContextFactory,
  TenantMailbox,
  TenantProgressReporter,
} from '@wisecom/atlas-types';
import type { BackupUseCase } from '@wisecom/atlas-types';
import type {
  TenantBackupOrchestrator as ITenantBackupOrchestrator,
  TenantBackupOptions,
  TenantBackupResult,
  MailboxBackupOutcome,
} from '@wisecom/atlas-types';
import {
  MAILBOX_DISCOVERY_TOKEN,
  MANIFEST_REPOSITORY_TOKEN,
  NotFoundError,
  StorageFullError,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import { BACKUP_USE_CASE_TOKEN } from '@wisecom/atlas-types';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { normalize_owner_id } from '@wisecom/atlas-core/services/shared/identifier-normalization';
import {
  create_tenant_backup_tally,
  run_mailbox_workers,
  type TenantBackupPass,
  type TenantBackupTally,
} from '@/services/backup/tenant-mailbox-workers';

const DEFAULT_CONCURRENCY = 4;
const always_false = (): boolean => false;

@injectable()
export class DefaultTenantBackupOrchestrator implements ITenantBackupOrchestrator {
  constructor(
    @inject(MAILBOX_DISCOVERY_TOKEN) private readonly _discovery: MailboxDiscoveryService,
    @inject(BACKUP_USE_CASE_TOKEN) private readonly _backup: BackupUseCase,
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(MANIFEST_REPOSITORY_TOKEN) private readonly _manifests: ManifestRepository,
  ) {}

  /**
   * Backs up every mailbox the tenant run selects, `concurrency` at a time, after failing the
   * excluded mailboxes that already have backups. One mailbox's failure is recorded in its outcome
   * and does not stop the others; a full storage target stops the run and is thrown with the
   * mailboxes it never attempted.
   */
  async backup_tenant(
    tenant_id: string,
    options: TenantBackupOptions = {},
  ): Promise<TenantBackupResult> {
    const pass = this.start_tenant_pass(tenant_id, options);
    const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;

    const { all, mailboxes, excluded } = await this.discover_backup_mailboxes(
      tenant_id,
      pass.progress,
    );

    const outcomes = await this.report_excluded_with_history(tenant_id, excluded);
    const tally = create_tenant_backup_tally(mailboxes, outcomes);

    await run_mailbox_workers(pass, tally, Math.min(concurrency, mailboxes.length));

    pass.progress?.finish();

    if (tally.missing_key) throw tally.missing_key;
    throw_if_tenant_storage_full(tally);

    return {
      outcomes,
      total_mailboxes: all.length,
      succeeded: tally.done_count,
      failed: tally.error_count,
      interrupted: pass.should_interrupt(),
      elapsed_ms: Date.now() - pass.start,
    };
  }

  /** Captures the run's start time, controls and progress reporter for its workers. */
  private start_tenant_pass(tenant_id: string, options: TenantBackupOptions): TenantBackupPass {
    return {
      backup: this._backup,
      tenant_id,
      options,
      start: Date.now(),
      should_interrupt: options.should_interrupt ?? always_false,
      should_force_stop: options.should_force_stop ?? always_false,
      progress: options.progress,
    };
  }

  /**
   * Lists the tenant's mailboxes and splits them into those the run backs up and those it excludes,
   * logging the counts and announcing how many will be backed up.
   */
  private async discover_backup_mailboxes(
    tenant_id: string,
    progress: TenantProgressReporter | undefined,
  ): Promise<DiscoveredMailboxes> {
    const all = await this._discovery.list_tenant_mailboxes(tenant_id);
    const mailboxes = all.filter(is_backed_up_by_tenant_run);
    const excluded = all.filter((m) => !is_backed_up_by_tenant_run(m));
    const shared_count = mailboxes.filter((m) => m.mailbox_purpose === 'shared').length;
    const lookup_failed_count = excluded.filter((m) => m.purpose_lookup_error).length;

    logger.info(
      `Discovered ${mailboxes.length} mailbox(es) for backup (${shared_count} shared, ` +
        `${excluded.length - lookup_failed_count} unlicensed non-shared skipped, ` +
        `${lookup_failed_count} skipped after a failed mailboxSettings lookup)`,
    );
    progress?.set_mailbox_count(mailboxes.length);
    return { all, mailboxes, excluded };
  }

  /**
   * Fails every excluded mailbox that already has backups, by object ID and reason. A mailbox that
   * drops out of selection (shared converted to user before licensing, or a failed userPurpose
   * lookup) would otherwise stop being backed up while the run reports success (issue #480).
   * History is either a v6 object-ID prefix or a v5 prefix keyed by the lowercased primary
   * address (issue #514). Never-backed-up unlicensed users stay a quiet skip.
   */
  private async report_excluded_with_history(
    tenant_id: string,
    excluded: TenantMailbox[],
  ): Promise<MailboxBackupOutcome[]> {
    if (excluded.length === 0) return [];
    const with_history = new Set(await this.list_backed_up_owner_ids(tenant_id));
    return excluded
      .filter(
        (m) =>
          with_history.has(normalize_owner_id(m.user_id)) ||
          (!!m.mail && with_history.has(normalize_owner_id(m.mail))),
      )
      .map((m) => {
        const error = `excluded from tenant backup but has existing backups: ${exclusion_reason(m)}`;
        logger.error(`Mailbox ${m.mail} ${error}`);
        return { owner_id: m.user_id, owner_email: m.mail, error };
      });
  }

  /** Owner IDs with stored manifests; none when the tenant has no bucket yet. */
  private async list_backed_up_owner_ids(tenant_id: string): Promise<string[]> {
    try {
      return await this._manifests.list_owner_ids(
        await this._tenant_factory.create_storage_only(tenant_id),
      );
    } catch (err) {
      if (err instanceof NotFoundError) return [];
      throw err;
    }
  }
}

/** The tenant's mailboxes, and the split between those the run backs up and those it excludes. */
interface DiscoveredMailboxes {
  readonly all: TenantMailbox[];
  readonly mailboxes: TenantMailbox[];
  readonly excluded: TenantMailbox[];
}

/** Throws a storage-full error naming the mailboxes the run never attempted, if storage filled. */
function throw_if_tenant_storage_full(tally: TenantBackupTally): void {
  if (tally.capacity) {
    throw new StorageFullError({
      cause: tally.capacity,
      unattempted_owners: tally.pending.map((mailbox) => mailbox.mail || mailbox.user_id),
    });
  }
}

/** Graph serves mail for licensed users and shared mailboxes; anything else is rejected. */
function is_backed_up_by_tenant_run(m: TenantMailbox): boolean {
  return m.has_exchange_license || m.mailbox_purpose === 'shared';
}

function exclusion_reason(m: TenantMailbox): string {
  if (m.purpose_lookup_error) {
    return `mailboxSettings lookup failed (${m.purpose_lookup_error}), so a shared mailbox could not be detected`;
  }
  return 'no Exchange Online license and not a shared mailbox';
}
