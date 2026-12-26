import { emit_operation_progress } from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import { RestoreWriteRefusals } from '@wisecom/atlas-core/services/shared/restore-target/restore-write-refusals';
import {
  assert_renameable,
  resolve_restore_root,
} from '@wisecom/atlas-drive/restore/restore-destination';
import type { ItemSharingRestoreDeps } from '@wisecom/atlas-drive/restore/item-sharing-restore';
import type { DriveRestoreSelection } from '@wisecom/atlas-drive/restore/restore-selection';
import { SharingRestoreTally } from '@wisecom/atlas-drive/restore/sharing-restore-tally';
import type {
  OutcomeUnknownFile,
  SharePointDocumentLibrary,
  SharePointRestoreOptions,
  SharePointSiteConnector,
  TenantContext,
} from '@wisecom/atlas-types';
import type { DriveChainEntryRow } from '@wisecom/atlas-drive/shared/snapshot-chain/manifest-chain';
import type { EntryRouting } from '@/services/restore/entry-routing';
import {
  find_removed_source_libraries,
  type SourceSiteLibraries,
} from '@/services/restore/removed-source-libraries';

/** Which site's snapshot a restore reads, under which context, and the caller's options. */
export interface RestoreRunSource {
  readonly connector: SharePointSiteConnector;
  readonly ctx: TenantContext;
  readonly tenant_id: string;
  readonly site_id: string;
  readonly options: SharePointRestoreOptions;
}

/** The site a restore writes to and that site's libraries. */
export interface SharePointRestoreTarget {
  readonly target_site: string;
  readonly cross_site: boolean;
  /** Empty when the source site's listing failed. */
  readonly target_libraries: SharePointDocumentLibrary[];
  /** Recorded libraries the source site no longer has; empty for a restore into another site. */
  readonly removed_libraries: SourceSiteLibraries['removed_libraries'];
}

/**
 * The values one restore carries through its file and folder passes. The folder cache, routing
 * memo, sharing tally, and error and outcome-unknown lists are the run's own objects, shared by
 * reference.
 */
export interface SharePointRestoreRun {
  readonly connector: SharePointSiteConnector;
  readonly ctx: TenantContext;
  readonly tenant_id: string;
  readonly target_site: string;
  readonly options: SharePointRestoreOptions;
  readonly selection: DriveRestoreSelection;
  readonly conflict: NonNullable<SharePointRestoreOptions['conflict_behavior']>;
  readonly restore_root: string;
  /** Folder cache keyed by "drive_id:path" since entries span multiple document libraries. */
  readonly folder_ids: Map<string, string>;
  readonly refusals: RestoreWriteRefusals;
  readonly sharing: ItemSharingRestoreDeps;
  readonly routing: EntryRouting;
  readonly errors: string[];
  readonly outcome_unknown: OutcomeUnknownFile[];
}

/** How many selected files the file pass restored and how many it skipped. */
export interface RestoreFileCounts {
  readonly files_restored: number;
  readonly files_skipped: number;
}

/**
 * Names the site the restore writes to and lists its libraries. For a restore into the source site
 * it also finds the selected entries' libraries that no longer exist there.
 *
 * @throws Error when a cross-site restore targets a site with no document library.
 */
export async function resolve_restore_target(
  source: RestoreRunSource,
  selection: DriveRestoreSelection,
  chain: readonly DriveChainEntryRow[],
): Promise<SharePointRestoreTarget> {
  const { connector, tenant_id, site_id, options } = source;
  const target_site = options.target_site_id ?? site_id;
  // Entry drive ids belong to the source site, so a cross-site restore has to
  // re-point every upload at a library of the target site.
  const cross_site = target_site !== site_id;
  const site = { tenant_id, owner_id: target_site };
  if (!cross_site) {
    const { libraries: target_libraries, removed_libraries } = await find_removed_source_libraries(
      connector,
      site,
      selection.entries,
      chain,
    );
    return { target_site, cross_site, target_libraries, removed_libraries };
  }
  const target_libraries = await connector.list_document_libraries(site);
  if (target_libraries.length === 0) {
    throw new Error(
      `Target site ${target_site} has no document libraries to restore into; ` +
        `refusing to fall back to the source site`,
    );
  }
  return { target_site, cross_site, target_libraries, removed_libraries: new Map() };
}

/**
 * Creates the run's shared state, validates a rename, picks the restore root, builds the routing
 * that places each entry in a library, then reports the run as processing.
 *
 * @throws Error when a rename resolves to more than one file.
 */
export function start_restore_run(
  source: RestoreRunSource,
  selection: DriveRestoreSelection,
  target: SharePointRestoreTarget,
): SharePointRestoreRun {
  const { options } = source;
  const conflict = options.conflict_behavior ?? 'rename';
  const folder_ids = new Map<string, string>();
  const errors: string[] = [];
  const outcome_unknown: OutcomeUnknownFile[] = [];
  const sharing: ItemSharingRestoreDeps = {
    connector: source.connector,
    restore_permissions: options.restore_permissions === true,
    tally: new SharingRestoreTally(),
  };

  assert_renameable(options.rename_to, selection.files.length);
  const restore_root = resolve_restore_root(options);
  const routing: EntryRouting = {
    cross_site: target.cross_site,
    target_libraries: target.target_libraries,
    removed_libraries: target.removed_libraries,
    // Resolved once per source library rather than per file: the answer is the
    // same for every entry of a library, and an unresolvable one should be
    // reported once instead of once per skipped file.
    destination_by_source_drive: new Map<string, string | undefined>(),
    single_source_library: new Set(selection.entries.map((e) => e.drive_id)).size === 1,
  };
  emit_operation_progress(options, {
    operation: 'restore',
    workload: 'sharepoint',
    phase: 'processing',
    processed: 0,
    total: selection.files.length,
  });
  return {
    connector: source.connector,
    ctx: source.ctx,
    tenant_id: source.tenant_id,
    target_site: target.target_site,
    options,
    selection,
    conflict,
    restore_root,
    folder_ids,
    refusals: new RestoreWriteRefusals(),
    sharing,
    routing,
    errors,
    outcome_unknown,
  };
}
