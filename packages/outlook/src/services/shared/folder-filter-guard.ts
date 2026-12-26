import { NotFoundError } from '@wisecom/atlas-types';

/**
 * Refuses an empty folder filter, before any storage read or Graph call.
 *
 * The backup reads an empty list as "no filter", so a caller whose folder list came out empty
 * stored every folder it meant to leave out (issue #1213). An omitted filter still means every
 * folder. A list of blank selectors is not empty: it matches no folder, which the selection refuses.
 */
export function refuse_empty_folder_filter(folder_filter: readonly string[] | undefined): void {
  if (folder_filter?.length !== 0) return;
  throw new NotFoundError('The folder filter is empty; omit it to back up every folder');
}
