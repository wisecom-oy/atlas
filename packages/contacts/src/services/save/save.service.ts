import { normalize_owner_id } from '@wisecom/atlas-core/services/shared/identifier-normalization';
import type { ArchiveTarget } from '@wisecom/atlas-core/services/shared/save-archive/file-save-zip-writer';
import { write_item_save_archive } from '@wisecom/atlas-core/services/shared/save-archive/item-save-archive';
import {
  begin_operation_progress,
  finish_operation_progress,
} from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import {
  resolve_save_target,
  settle_empty_save_target,
  settle_failed_save_target,
} from '@wisecom/atlas-core/services/shared/save-archive/save-archive-target';
import { inject, injectable } from 'inversify';
import {
  CONTACTS_MANIFEST_REPOSITORY_TOKEN,
  NotFoundError,
  TENANT_CONTEXT_FACTORY_TOKEN,
  type ContactManifestEntry,
  type ContactsManifestRepository,
  type ContactsSaveOptions,
  type ContactsSaveResult,
  type ContactsSaveUseCase,
  type ContactsSnapshotManifest,
  type TenantContext,
  type TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  contact_label,
  empty_contact_tally,
  export_contact,
  type ContactExportTally,
} from '@/services/save/contact-export';
import { contacts_index_document, folder_directory } from '@/services/save/contacts-archive-layout';

/** Saves one contacts snapshot as a zip of vCards. Reads storage only; never calls Graph. */
@injectable()
export class ContactsSaveService implements ContactsSaveUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(CONTACTS_MANIFEST_REPOSITORY_TOKEN)
    private readonly _manifests: ContactsManifestRepository,
  ) {}

  /** Writes every contact of the snapshot to the output zip and reports what was saved. */
  async save_snapshot(
    tenant_id: string,
    mailbox_id: string,
    options: ContactsSaveOptions,
  ): Promise<ContactsSaveResult> {
    const mailbox = normalize_owner_id(mailbox_id);
    // Resolved before anything else so a failure below can still settle the target.
    const { target, output_path } = resolve_save_target(options, () =>
      default_output_path(options.snapshot_id),
    );
    try {
      if (begin_operation_progress(options, 'save', 'contacts')) {
        finish_operation_progress(options, 'save', 'contacts', 0, 0);
        await settle_empty_save_target(target, true);
        return interrupted_before_start(options.snapshot_id, options.output_path ?? '');
      }
      const ctx = await this._tenant_factory.create_readonly(tenant_id);
      try {
        return await this.save_with_context(ctx, mailbox, target, output_path, options);
      } finally {
        ctx.destroy();
      }
    } catch (err) {
      settle_failed_save_target(target);
      throw err;
    }
  }

  private async save_with_context(
    ctx: TenantContext,
    mailbox_id: string,
    target: ArchiveTarget,
    output_path: string,
    options: ContactsSaveOptions,
  ): Promise<ContactsSaveResult> {
    const manifest = await this._manifests.find_by_snapshot(ctx, mailbox_id, options.snapshot_id);
    if (manifest === undefined) {
      throw new NotFoundError(
        `Contacts snapshot ${options.snapshot_id} not found for mailbox ${mailbox_id}`,
      );
    }
    const directories = folder_directories(manifest);
    const tally = empty_contact_tally();
    const outcome = await write_item_save_archive({
      workload: 'contacts',
      target,
      output_path,
      output_mode: options.output_mode,
      control: options,
      items: entries_in_folder_order(manifest),
      describe: (entry) => contact_label(entry),
      export_item: (entry, write) =>
        export_contact(ctx, entry, directory_of(directories, entry), tally, write),
      write_index: (write, visit) =>
        write(
          'contacts.json',
          Buffer.from(
            contacts_index_document({
              manifest,
              directories,
              saved: tally.saved,
              left_out: tally.left_out,
              visit,
            }),
            'utf8',
          ),
        ),
    });
    return {
      snapshot_id: manifest.snapshot_id,
      folders_saved: manifest.folders.length,
      contacts_saved: tally.saved.length,
      photos_saved: tally.photos_saved,
      errors: report_lines(tally),
      output_path,
      total_bytes: outcome.total_bytes,
      interrupted: outcome.interrupted,
    };
  }
}

/** The archive folder of every folder the snapshot lists, by folder ID. */
function folder_directories(manifest: ContactsSnapshotManifest): Map<string, string> {
  return new Map(
    manifest.folders.map((folder) => [
      folder.folder_id,
      folder_directory(folder, folder.folder_id),
    ]),
  );
}

/** A contact whose folder the manifest does not list still gets a folder of its own. */
function directory_of(
  directories: ReadonlyMap<string, string>,
  entry: ContactManifestEntry,
): string {
  return directories.get(entry.folder_id) ?? folder_directory(undefined, entry.folder_id);
}

/** Contacts grouped by folder in the manifest's folder order, then by name. */
function entries_in_folder_order(manifest: ContactsSnapshotManifest): ContactManifestEntry[] {
  const folder_rank = new Map(manifest.folders.map((folder, index) => [folder.folder_id, index]));
  const rank = (entry: ContactManifestEntry): number =>
    folder_rank.get(entry.folder_id) ?? manifest.folders.length;
  return [...manifest.entries].sort(
    (a, b) => rank(a) - rank(b) || (a.display_name ?? '').localeCompare(b.display_name ?? '', 'en'),
  );
}

/** One line per object the archive lacks. */
function report_lines(tally: ContactExportTally): string[] {
  return tally.left_out.map(({ entry, object, reason }) =>
    object === 'contact'
      ? `${contact_label(entry)}: left out, ${reason}`
      : `${contact_label(entry)}: photo left out, ${reason}`,
  );
}

function interrupted_before_start(snapshot_id: string, output_path: string): ContactsSaveResult {
  return {
    snapshot_id,
    folders_saved: 0,
    contacts_saved: 0,
    photos_saved: 0,
    errors: [],
    output_path,
    total_bytes: 0,
    interrupted: true,
  };
}

function default_output_path(snapshot_id: string): string {
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `contacts-${snapshot_id}-${ts}.zip`;
}
