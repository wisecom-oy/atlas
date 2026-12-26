import type { MailFolder, Manifest } from '@wisecom/atlas-types';

/**
 * The folders a series of manifests records, without the manifests. The first manifest added that
 * names a folder describes it, so add the most relevant first.
 */
export class RecordedFolderList {
  private readonly _folders = new Map<string, MailFolder>();

  add(manifest: Pick<Manifest, 'folders'>): void {
    for (const folder of manifest.folders ?? []) {
      if (!this._folders.has(folder.folder_id)) this._folders.set(folder.folder_id, folder);
    }
  }

  list(): MailFolder[] {
    return [...this._folders.values()];
  }
}
