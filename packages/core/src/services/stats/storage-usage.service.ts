import { inject, injectable } from 'inversify';
import {
  CALENDAR_MANIFEST_REPOSITORY_TOKEN,
  CONTACTS_MANIFEST_REPOSITORY_TOKEN,
  ConfigError,
  MANIFEST_REPOSITORY_TOKEN,
  ONEDRIVE_MANIFEST_REPOSITORY_TOKEN,
  SHAREPOINT_MANIFEST_REPOSITORY_TOKEN,
  TEAMS_INDEX_REPOSITORY_TOKEN,
  STORAGE_INVENTORY_FACTORY_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
  BUCKET_NAME_RESOLVER_TOKEN,
} from '@wisecom/atlas-types';
import type {
  BucketNameResolver,
  CalendarManifestRepository,
  ContactsManifestRepository,
  LogicalWorkload,
  ManifestRepository,
  OneDriveManifestRepository,
  SharePointManifestRepository,
  TeamsIndexRepository,
  StorageInventoryFactory,
  StorageUsage,
  StorageUsageRequest,
  StorageUsageWorkload,
  StorageUsageUseCase,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import { logger } from '@/utils/logger';
import { ATLAS_CONFIG_TOKEN, type S3Config } from '@/utils/config';
import { storage_endpoint_fingerprint } from '@/services/stats/storage-endpoint-fingerprint';
import { sum_entry_bytes } from '@/services/stats/outlook-summary-aggregator';
import { require_every_summary } from '@/services/stats/require-every-summary';
import { run_usage_listing } from '@/services/stats/storage-usage-run';
import {
  decode_state,
  encode_state,
  fresh_state,
  is_complete,
  type UsageState,
} from '@/services/stats/storage-usage-state';
import { owner_rows, sum_counts, to_totals } from '@/services/stats/storage-usage-tally';
import { sum_newest_snapshot_bytes } from '@/services/stats/newest-snapshot-bytes';

type LogicalBytes = Record<LogicalWorkload, number>;

const WORKLOAD_ORDER: readonly StorageUsageWorkload[] = [
  'outlook',
  'onedrive',
  'sharepoint',
  'teams',
  'contacts',
  'calendar',
  'meta',
  'other',
];

@injectable()
export class StorageUsageService implements StorageUsageUseCase {
  // eslint-disable-next-line max-params -- DI constructor: one injected port per parameter
  constructor(
    @inject(STORAGE_INVENTORY_FACTORY_TOKEN)
    private readonly _open_inventory: StorageInventoryFactory,
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(MANIFEST_REPOSITORY_TOKEN) private readonly _manifests: ManifestRepository,
    @inject(ONEDRIVE_MANIFEST_REPOSITORY_TOKEN)
    private readonly _od_manifests: OneDriveManifestRepository,
    @inject(SHAREPOINT_MANIFEST_REPOSITORY_TOKEN)
    private readonly _sp_manifests: SharePointManifestRepository,
    @inject(TEAMS_INDEX_REPOSITORY_TOKEN)
    private readonly _teams_indexes: TeamsIndexRepository,
    @inject(CONTACTS_MANIFEST_REPOSITORY_TOKEN)
    private readonly _contacts_manifests: ContactsManifestRepository,
    @inject(CALENDAR_MANIFEST_REPOSITORY_TOKEN)
    private readonly _calendar_manifests: CalendarManifestRepository,
    @inject(ATLAS_CONFIG_TOKEN) private readonly _config: S3Config,
    @inject(BUCKET_NAME_RESOLVER_TOKEN) private readonly _bucket_names: BucketNameResolver,
  ) {}

  /**
   * Lists the bucket on the configured endpoint and reports what it holds. Stops early on the
   * request allowance or the abort signal and returns a continuation token instead of throwing.
   *
   * A request that fails mid-run is rethrown, carrying the token for the last page boundary as
   * `continuation_token` (read it with {@link get_storage_usage_token}), so a transient S3 error
   * on a long listing costs the failed page rather than everything counted before it.
   */
  async measure_storage_usage(
    tenant_id: string,
    request: StorageUsageRequest = {},
  ): Promise<StorageUsage> {
    validate_request(request);
    const identity = {
      tenant_id,
      endpoint_id: storage_endpoint_fingerprint(
        this._config.s3_endpoint,
        this._config.s3_region,
        this._bucket_names.resolve(tenant_id).name,
      ),
      breakdown: request.breakdown ?? 'workload',
    };
    const state = request.continuation_token
      ? decode_state(request.continuation_token, identity)
      : fresh_state(identity, new Date());
    const inventory = this._open_inventory(tenant_id);

    try {
      await run_usage_listing(state, inventory, {
        max_requests: request.max_list_requests,
        signal: request.abort_signal,
      });
    } catch (err) {
      attach_continuation_token(err, encode_state(state));
      throw err;
    }

    const complete = is_complete(state);
    const logical = complete ? await this.read_logical_bytes(tenant_id) : undefined;
    return build_report(state, complete, logical);
  }

  /**
   * Sums the logical sizes the stored backups protect. Outlook, OneDrive and SharePoint manifests
   * hold one run's changes each, so every snapshot counts; Contacts, Calendar and Teams snapshots
   * are complete, so only each owner's newest counts. Needs the data key, so a bucket that holds
   * no backups, or a copy without its key, has none; the report then omits the figure rather than
   * failing the measurement it already has.
   */
  private async read_logical_bytes(tenant_id: string): Promise<LogicalBytes | undefined> {
    let ctx: TenantContext | undefined;
    try {
      ctx = await this._tenant_factory.create_readonly(tenant_id);
      // Every workload's totals come from the summary rows, which hold each snapshot's size (#726).
      const outlook = require_every_summary(
        await this._manifests.list_all_snapshot_summaries(ctx),
        'Outlook',
      );
      const onedrive = require_every_summary(
        await this._od_manifests.list_all_snapshot_summaries(ctx),
        'OneDrive',
      );
      const sharepoint = require_every_summary(
        await this._sp_manifests.list_all_snapshot_summaries(ctx),
        'SharePoint',
      );
      const contacts = require_every_summary(
        await this._contacts_manifests.list_all_snapshot_summaries(ctx),
        'Contacts',
      );
      const calendar = require_every_summary(
        await this._calendar_manifests.list_all_snapshot_summaries(ctx),
        'Calendar',
      );
      let teams = 0;
      for await (const { summaries } of this._teams_indexes.stream_team_summaries(ctx)) {
        teams += sum_newest_snapshot_bytes(
          summaries.map((snapshot) => ({
            owner_id: snapshot.team_id,
            created_at: snapshot.created_at,
            size_bytes: snapshot.size_bytes,
          })),
        );
      }
      return {
        outlook: sum_entry_bytes(outlook),
        onedrive: sum_total_size_bytes(onedrive),
        sharepoint: sum_total_size_bytes(sharepoint),
        teams,
        contacts: sum_newest_mailbox_bytes(contacts),
        calendar: sum_newest_mailbox_bytes(calendar),
      };
    } catch (err) {
      logger.warn(`Logical size not reported: manifests could not be read (${String(err)})`);
      return undefined;
    } finally {
      ctx?.destroy();
    }
  }
}

/** Sums the stored size of each snapshot a summary row describes. */
function sum_total_size_bytes(summaries: readonly { readonly total_size_bytes: number }[]): number {
  return summaries.reduce((sum, summary) => sum + summary.total_size_bytes, 0);
}

/** The size of each mailbox's newest Contacts or Calendar snapshot, summed. */
function sum_newest_mailbox_bytes(
  summaries: readonly {
    readonly mailbox_id: string;
    readonly created_at: Date;
    readonly total_size_bytes: number;
  }[],
): number {
  return sum_newest_snapshot_bytes(
    summaries.map((summary) => ({
      owner_id: summary.mailbox_id,
      created_at: summary.created_at,
      size_bytes: summary.total_size_bytes,
    })),
  );
}

/** Options arrive from SDK callers as untyped JavaScript; refuse what would mislead the run. */
function validate_request(request: StorageUsageRequest): void {
  const { breakdown, max_list_requests, continuation_token } = request;
  if (breakdown !== undefined && breakdown !== 'workload' && breakdown !== 'owner') {
    throw new ConfigError(`breakdown must be "workload" or "owner", got ${String(breakdown)}.`);
  }
  if (
    max_list_requests !== undefined &&
    (!Number.isSafeInteger(max_list_requests) || max_list_requests < 1)
  ) {
    throw new ConfigError('maxListRequests must be a positive integer.');
  }
  if (
    continuation_token !== undefined &&
    (typeof continuation_token !== 'string' || !continuation_token)
  ) {
    throw new ConfigError('continuationToken must be a nonempty string.');
  }
}

/** Non-enumerable, so logging and serialising the error stay unchanged. */
function attach_continuation_token(err: unknown, token: string): void {
  if (typeof err !== 'object' || err === null || !Object.isExtensible(err)) return;
  Object.defineProperty(err, 'continuation_token', {
    value: token,
    writable: true,
    configurable: true,
    enumerable: false,
  });
}

/** The token to resume a measurement that failed with `err`, if it carries one. */
export function get_storage_usage_token(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null || !('continuation_token' in err)) return undefined;
  return typeof err.continuation_token === 'string' ? err.continuation_token : undefined;
}

function build_report(
  state: UsageState,
  complete: boolean,
  logical: LogicalBytes | undefined,
): StorageUsage {
  const totals = sum_counts(Object.values(state.by_workload));
  return {
    started_at: state.started_at,
    measured_at: new Date().toISOString(),
    complete,
    ...(complete ? {} : { continuation_token: encode_state(state) }),
    versions_visible: state.versions_visible,
    incomplete_uploads_visible: state.uploads.visible,
    list_requests: state.requests,
    stored_bytes: totals.current_bytes + totals.noncurrent_bytes + totals.upload_bytes,
    totals: to_totals(totals),
    // Listing order depends on which prefix finished first; the report does not.
    by_workload: Object.fromEntries(
      WORKLOAD_ORDER.flatMap((workload) => {
        const counts = state.by_workload[workload];
        return counts ? [[workload, to_totals(counts)]] : [];
      }),
    ),
    ...(state.by_owner ? { by_owner: owner_rows(state.by_owner) } : {}),
    ...(logical
      ? {
          logical_bytes_referenced: Object.values(logical).reduce((sum, bytes) => sum + bytes, 0),
          logical_bytes_by_workload: logical,
        }
      : {}),
  };
}
