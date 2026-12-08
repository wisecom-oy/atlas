import type { GraphContactFolder } from '@wisecom/atlas-types';

/** A folder's label in progress rows and status: the default folder's name, otherwise its path. */
export function folder_label(folder: GraphContactFolder): string {
  return folder.path.length === 0 ? folder.display_name : folder.path.join('/');
}
