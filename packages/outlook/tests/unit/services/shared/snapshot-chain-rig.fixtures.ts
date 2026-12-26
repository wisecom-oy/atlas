import 'reflect-metadata';
import { PassThrough } from 'node:stream';
import { vi } from 'vitest';
import type {
  MailboxConnector,
  RestoreConnector,
  RestoreOptions,
  RestoreResult,
  SaveOptions,
  SaveResult,
  SyncOptions,
} from '@wisecom/atlas-types';
import type { ChainRig, RigBackup } from '@wisecom/atlas-types/testing/snapshot-chain/chain-rig';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { versioned_tenant_bucket } from '@wisecom/atlas-types/testing/tenant-context/versioned-tenant-bucket';
import { read_zip_entries } from '@wisecom/atlas-types/testing/zip-entry-reader';
import { S3MailboxDeltaCursorRepository } from '@/adapters/s3-mailbox-delta-cursor-repository.adapter';
import { outlook_manifest_key } from '@/adapters/outlook-manifest-reader';
import { S3OutlookManifestRepository } from '@/adapters/s3-outlook-manifest-repository.adapter';
import { outlook_summary_key } from '@/adapters/outlook-snapshot-summary-layout';
import { MailboxSyncService } from '@/services/backup/mailbox-sync.service';
import { DeletionService } from '@/services/deletion/deletion.service';
import { RestoreService } from '@/services/restore/restore.service';
import { OutlookSnapshotPruneService } from '@/services/retention/prune.service';
import { SaveService } from '@/services/save/save.service';
import { MailboxStatusService } from '@/services/status/mailbox-status.service';
import { VerificationService } from '@/services/verification/verification.service';
import {
  SimulatedMailbox,
  simulated_mailbox_connector,
} from '../backup/simulated-mailbox.fixtures';

const TENANT = 'tenant-test';
const OWNER = '00000000-0000-0000-0000-00000000abcd';

/** The folder of the simulated mailbox that only `include_recoverable_items` lists. */
export const RECOVERABLE_FOLDER = 'recoverable';

/** What a save reported, and the subjects of the messages in its archive. */
interface SavedArchive {
  readonly result: SaveResult;
  readonly messages: string[];
}

/** The shared chain rig with what only Outlook has. */
export interface OutlookChainRig extends ChainRig {
  readonly mailbox: SimulatedMailbox;
  /** Graph requests that fail, such as `fetch_delta f1`. */
  readonly refused_requests: Set<string>;
  readonly back_up: (options?: SyncOptions) => Promise<RigBackup>;
  readonly restore_mailbox: (options?: RestoreOptions) => Promise<RestoreResult>;
  readonly save_snapshot: (snapshot_id: string, options?: SaveOptions) => Promise<SavedArchive>;
  readonly save_mailbox: (options?: SaveOptions) => Promise<SavedArchive>;
}

/** Outlook's services over one encrypted in-memory bucket and a simulated mailbox. */
export function outlook_chain_rig(): OutlookChainRig {
  const bucket = versioned_tenant_bucket(TENANT);
  const mailbox = new SimulatedMailbox(['f1', 'f2', RECOVERABLE_FOLDER]);
  const refused_requests = new Set<string>();
  const simulated = simulated_mailbox_connector(mailbox, (request) => {
    if (refused_requests.has(request)) throw new Error(`refused: ${request}`);
  });
  const connector: MailboxConnector = {
    ...simulated,
    list_mail_folders: async (_mailbox, options) =>
      mailbox
        .folders()
        .map((folder) =>
          folder.folder_id === RECOVERABLE_FOLDER
            ? { ...folder, is_recoverable_items: true }
            : folder,
        )
        .filter((folder) => options?.include_recoverable_items || !folder.is_recoverable_items),
  };
  const manifests = new S3OutlookManifestRepository();
  const cursors = new S3MailboxDeltaCursorRepository();
  const { leases } = stub_owner_leases();
  const { factory, ctx } = bucket;
  const backups = new MailboxSyncService(factory, connector, manifests, cursors, leases);
  const restores = new RestoreService(
    factory,
    manifests,
    connector,
    recording_restore_connector(),
    leases,
  );
  const saves = new SaveService(factory, manifests, connector);
  const verification = new VerificationService(factory, manifests);
  const prunes = new OutlookSnapshotPruneService(factory, manifests, leases);
  const deletion = new DeletionService(factory, manifests, leases);
  const status = new MailboxStatusService(factory, connector, manifests, cursors);
  const manifest_key = (snapshot_id: string): string => outlook_manifest_key(OWNER, snapshot_id);

  const save_with = async <T>(run: (output: PassThrough) => Promise<T>) => {
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on('data', (chunk: Buffer) => chunks.push(chunk));
    output.on('error', () => undefined);
    const result = await run(output);
    const messages = [...read_zip_entries(Buffer.concat(chunks)).values()]
      .map((content) => /^Subject: (.*)$/m.exec(content.toString('utf-8'))?.[1]?.trim())
      .filter((subject): subject is string => subject !== undefined)
      .sort();
    return { result, messages };
  };
  const save = (snapshot_id: string, options: SaveOptions = {}) =>
    save_with((output) => saves.save_snapshot(TENANT, snapshot_id, { ...options, output }));
  return {
    bucket,
    overwrite: (key, data) => bucket.storage.put(key, data),
    mailbox,
    refused_requests,
    save_snapshot: save,
    move_clock: (milliseconds) => void vi.setSystemTime(Date.now() + milliseconds),
    put: (message) => mailbox.put(message, 'f1'),
    remove: (message) => mailbox.delete(message),
    refuse_content: (message) => {
      refused_requests.add(`fetch_mime ${message}`);
      return () => void refused_requests.delete(`fetch_mime ${message}`);
    },
    manifest_key,
    snapshot_summary_key: outlook_summary_key(OWNER),
    /** Runs a backup a minute after the one before. */
    back_up: async (options: SyncOptions = {}) => {
      vi.advanceTimersByTime(60_000);
      const result = await backups.sync_mailbox(TENANT, OWNER, options);
      return { id: result.snapshot.id, warnings: result.summary.warnings };
    },
    read_manifest: (snapshot_id: string) =>
      manifests.read_manifest_at(ctx, manifest_key(snapshot_id)),
    restore: (snapshot_id: string, options: RestoreOptions = {}) =>
      restores.restore_snapshot(TENANT, snapshot_id, options),
    restore_mailbox: (options: RestoreOptions = {}) =>
      restores.restore_mailbox(TENANT, OWNER, options),
    save_mailbox: (options: SaveOptions = {}) =>
      save_with((output) => saves.save_mailbox(TENANT, OWNER, { ...options, output })),
    items_of: async (snapshot_id, options) => (await save(snapshot_id, options)).messages,
    verify: (snapshot_id: string) => verification.verify_snapshot_integrity(TENANT, snapshot_id),
    prune: (before: Date) => prunes.prune_snapshots(TENANT, OWNER, { before }),
    delete_snapshot: (snapshot_id: string) => deletion.delete_snapshot(TENANT, snapshot_id),
    erase: () => deletion.delete_mailbox_data(TENANT, OWNER),
    status: () => status.check_mailbox_status(TENANT, OWNER),
  };
}

/** A restore target that accepts every folder and message. */
function recording_restore_connector(): RestoreConnector {
  let sequence = 0;
  return {
    create_mail_folder: async (_mailbox, display_name) => ({
      folder_id: `created-${++sequence}`,
      display_name,
      folder_path: display_name,
      total_item_count: 0,
    }),
    find_child_mail_folder: async () => undefined,
    find_well_known_folder_role: async () => undefined,
    create_message: async () => `message-${++sequence}`,
    add_attachment: async () => undefined,
    create_upload_session: async () => ({ upload_url: 'https://upload/', expiration: '' }),
    upload_attachment_chunk: async () => undefined,
  };
}
