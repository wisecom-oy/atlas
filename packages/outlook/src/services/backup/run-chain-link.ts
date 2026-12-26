import type { MailFolder, Manifest, SnapshotChainLink, SyncOptions } from '@wisecom/atlas-types';
import { load_owner_erasure } from '@wisecom/atlas-core/services/shared/snapshot-manifests/owner-erasure-record';
import { snapshot_id_of_key } from '@wisecom/atlas-core/services/shared/snapshot-manifests/snapshot-chain-check';
import {
  describe_missing_links,
  folder_capture_scope,
  link_onto,
  run_covers_chain,
  start_of_chain,
  unhealed_chain_warning,
  WHOLE_OWNER_SCOPE,
} from '@wisecom/atlas-core/services/shared/snapshot-manifests/snapshot-chain-link';
import type { MailboxSyncTally } from '@/services/backup/mailbox-folder-sync-loop';
import type { MailboxSyncPlan } from '@/services/backup/mailbox-sync-plan';
import type { RunChain } from '@/services/backup/run-object-count';
import { read_manifest_or_undefined } from '@/services/catalog/chain-counts';
import { OutlookBaselineFold } from '@/services/retention/baseline-fold';

const JUNK_SCOPE = 'junk';
const RECOVERABLE_SCOPE = 'recoverable';

/** What a finished run knows about the mailbox's earlier snapshots and about how much it read. */
export interface MailboxChainRun {
  readonly chain: RunChain;
  readonly plan: MailboxSyncPlan;
  readonly tally: MailboxSyncTally;
  readonly options: SyncOptions;
}

/** A run's manifest with its place in the chain. */
export interface LinkedRunManifest {
  readonly manifest: Manifest;
  /** Why a chain with a missing snapshot goes on, when it does. */
  readonly warning?: string | undefined;
}

/**
 * Records in a run's manifest which snapshot it builds on (issue #1217).
 *
 * A run that read every folder in full starts a new chain. Its manifest then repeats every message
 * the older snapshots still show and the run neither listed nor recorded as removed, such as
 * Recoverable Items it left out, so it holds all a restore needs. That is also how the backup after
 * a gap closes it. Every other run builds on the newest snapshot.
 */
export async function link_manifest_to_chain(
  run: MailboxChainRun,
  manifest: Manifest,
): Promise<LinkedRunManifest> {
  const scopes = capture_scopes(run.options);
  const parent_id = await parent_snapshot(run);
  if (parent_id === undefined) return { manifest: { ...manifest, ...start_of_chain(scopes) } };

  const read_all = read_every_folder_in_full(run);
  const parent = read_all ? await read_parent(run, parent_id) : run.plan.resume.previous;
  const parent_scopes = parent?.snapshot_id === parent_id ? parent.captured_scopes : undefined;
  if (read_all && run_covers_chain(scopes, parent_scopes)) {
    const whole = await carry_older_messages(run.chain, manifest);
    if (scopes.includes(RECOVERABLE_SCOPE) || parent_scopes || !holds_recoverable_items(whole)) {
      return { manifest: { ...whole, ...start_of_chain(scopes) } };
    }
  }
  return continue_chain(run, manifest, link_onto(parent_id, parent_scopes, scopes), read_all);
}

/** The warning of a run that reads in full because the chain it would extend has a gap. */
export function gap_full_read_warning(missing: readonly string[]): string {
  return (
    `Not resuming the saved delta links: ${describe_missing_links(missing)}. Reading every ` +
    'folder in full so that nothing the missing snapshot recorded is skipped.'
  );
}

/** Links the manifest to an older snapshot, with a warning when the chain has a gap. */
function continue_chain(
  { plan }: MailboxChainRun,
  manifest: Manifest,
  link: SnapshotChainLink,
  read_all: boolean,
): LinkedRunManifest {
  const linked = { ...manifest, ...link };
  const missing = plan.missing_snapshot_ids;
  if (missing.length === 0) return { manifest: linked };
  const obstacle = read_all
    ? 'earlier runs captured folders this one left out. Run it once with the options they used'
    : 'this run did not read every folder in full';
  return { manifest: linked, warning: unhealed_chain_warning(missing, obstacle) };
}

/** What the run was asked to capture; see `SnapshotChainLink.captured_scopes`. */
function capture_scopes(options: SyncOptions): string[] {
  const folders = options.folder_filter ?? [];
  return [
    ...(folders.length > 0 ? folders.map(folder_capture_scope) : [WHOLE_OWNER_SCOPE]),
    ...(folders.length === 0 && options.exclude_junk !== true ? [JUNK_SCOPE] : []),
    ...(options.include_recoverable_items === true ? [RECOVERABLE_SCOPE] : []),
  ];
}

/**
 * The snapshot a run that is not self-contained needs. A resumed run needs the head its links
 * belong to, any other the newest, damaged or not, so that moving a damaged one aside later shows
 * as the gap it is. Undefined when nothing came before the run, or only what an erasure left.
 */
async function parent_snapshot({ chain, plan }: MailboxChainRun): Promise<string | undefined> {
  const { resume, chain_rows } = plan;
  if (Object.keys(resume.saved_links).length > 0) return resume.previous?.snapshot_id;
  const damaged_key = chain_rows.unreadable_keys[0];
  const newest =
    chain_rows.summaries[0]?.snapshot_id ?? (damaged_key && snapshot_id_of_key(damaged_key));
  if (newest === undefined) return undefined;
  const mailbox = { workload: 'outlook', owner_id: chain.owner_id } as const;
  const erased =
    resume.starts_over ?? (await load_owner_erasure(chain.ctx.storage, mailbox)).covers(newest);
  return erased ? undefined : newest;
}

async function read_parent(
  { chain }: MailboxChainRun,
  parent_id: string,
): Promise<Manifest | undefined> {
  const row = chain.rows.find(({ snapshot_id }) => snapshot_id === parent_id);
  return row && read_manifest_or_undefined(chain, row.manifest_key);
}

/** Whether the run listed every folder it selected to its end, from the beginning. */
function read_every_folder_in_full({ plan, tally }: MailboxChainRun): boolean {
  const { folders, excluded, selector_errors } = plan.folder_selection;
  const listed = ({ folder_id }: MailFolder): boolean =>
    tally.folders_read_in_full.has(folder_id) && tally.folders_listed_to_end.has(folder_id);
  return (
    folders.length > 0 &&
    folders.every(listed) &&
    selector_errors.length === 0 &&
    !excluded.some((folder) => folder.reason === 'deleted-during-listing')
  );
}

/**
 * The manifest with every message added that the older snapshots show and it does not hide, as a
 * prune folds a baseline. It comes back unchanged when they add none.
 */
async function carry_older_messages(chain: RunChain, manifest: Manifest): Promise<Manifest> {
  const fold = new OutlookBaselineFold();
  fold.add(manifest);
  for (const { manifest_key } of chain.rows) {
    const older = await read_manifest_or_undefined(chain, manifest_key);
    if (older === undefined) continue;
    fold.add(older);
    if (older.builds_on === null) break;
  }
  const whole = fold.result();
  const own_ids = new Set(manifest.entries.map((entry) => entry.object_id));
  const carried_object_ids = whole.entries
    .map((entry) => entry.object_id)
    .filter((object_id) => !own_ids.has(object_id));
  return carried_object_ids.length > 0 ? { ...whole, carried_object_ids } : manifest;
}

function holds_recoverable_items(manifest: Manifest): boolean {
  return manifest.entries.some((entry) => entry.recoverable_items === true);
}
