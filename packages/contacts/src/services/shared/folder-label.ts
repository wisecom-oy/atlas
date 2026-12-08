import type { GraphContactFolder } from '@wisecom/atlas-types';

/**
 * A folder's label in progress rows, status and stats: the default folder's name, otherwise its
 * path. Takes a Graph folder or a snapshot's folder record, which carry the same two fields.
 */
export function folder_label(folder: Pick<GraphContactFolder, 'display_name' | 'path'>): string {
  return folder.path.length === 0 ? folder.display_name : folder.path.join('/');
}
