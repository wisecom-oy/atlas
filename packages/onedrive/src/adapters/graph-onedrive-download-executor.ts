import { create_drive_download_executor } from '@wisecom/atlas-drive/backup/download/drive-download-executor';
import { client_holds_role } from '@wisecom/atlas-m365-graph';
import { ONEDRIVE_CHUNK_DOWNLOADER } from '@/adapters/graph-onedrive-chunk-downloader';

/** Application permissions that let an app read any user's OneDrive. */
const DRIVE_READ_ROLES = [
  'Files.Read.All',
  'Files.ReadWrite.All',
  'Sites.Read.All',
  'Sites.ReadWrite.All',
];

/**
 * The shared drive download executor, bound to OneDrive. A 403 on enumeration is checked against
 * the permissions in the app's token, so one refused drive is not reported as a missing grant
 * (issue #1168).
 */
export const ONEDRIVE_DOWNLOAD_EXECUTOR = create_drive_download_executor({
  workload: 'onedrive',
  read_permissions: ['Files.Read.All', 'Sites.Read.All'],
  verify_read_grant: {
    holds_grant: (client) => client_holds_role(client, DRIVE_READ_ROLES),
    also_refused: '',
    explanation:
      'The app holds the permission for this read, so Microsoft 365 refused this OneDrive alone. ' +
      'Check for a restriction on this account or its OneDrive site, or leave it out of the run.',
  },
  chunk_downloader: ONEDRIVE_CHUNK_DOWNLOADER,
});
