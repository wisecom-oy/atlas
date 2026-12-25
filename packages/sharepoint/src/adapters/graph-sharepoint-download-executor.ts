import { create_drive_download_executor } from '@wisecom/atlas-drive/backup/download/drive-download-executor';
import { SHAREPOINT_CHUNK_DOWNLOADER } from '@/adapters/graph-sharepoint-chunk-downloader';
import { can_read_root_site } from '@/adapters/graph-root-site-check';

const SITE_GRANT = 'a Sites.Selected grant on this site';

/**
 * The shared drive download executor, bound to SharePoint. A 403 on enumeration is checked against
 * the tenant's root site, so a site Graph refuses while the root site is readable is not reported
 * as a missing grant (issue #772).
 */
export const SHAREPOINT_DOWNLOAD_EXECUTOR = create_drive_download_executor({
  workload: 'sharepoint',
  read_permissions: ['Sites.Read.All'],
  grant_alternative: SITE_GRANT,
  verify_read_grant: {
    holds_grant: can_read_root_site,
    also_refused: " and for the tenant's root site",
    // A readable root site shows only that: an app on `Sites.Read.All` reads it, and so does one
    // whose `Sites.Selected` grants include it but not this site. So the message states what was
    // seen, not which grant the app holds, and names the per-site remedy too.
    explanation:
      "The same app can read the tenant's root site, so Graph refused this resource alone. A " +
      'SharePoint Embedded container site (URL under /contentstorage/) is refused this way: leave ' +
      'it out of the run, since retrying returns the same answer. If the app registration uses ' +
      `per-site grants, it needs ${SITE_GRANT}.`,
  },
  chunk_downloader: SHAREPOINT_CHUNK_DOWNLOADER,
});
