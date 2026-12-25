import type { ExcludedFolder, FolderExclusionReason } from '@wisecom/atlas-types';

/**
 * Whether a user can move mail into a folder pruned for this reason. Junk Email takes moved mail;
 * an unrecognised Recoverable Items subfolder might. Client-state and non-mail folders cannot.
 */
const EXCLUSION_CAN_RECEIVE_MAIL: Record<FolderExclusionReason, boolean> = {
  'junk-excluded': true,
  'recoverable-items-unrecognised': true,
  'hidden-system-folder': false,
  'recoverable-items-not-mail': false,
  'deleted-during-listing': true,
};

/** Whether a run left out a folder that a message could have been moved into. */
export function excluded_a_mail_destination(excluded: readonly ExcludedFolder[]): boolean {
  return excluded.some((folder) => EXCLUSION_CAN_RECEIVE_MAIL[folder.reason]);
}
