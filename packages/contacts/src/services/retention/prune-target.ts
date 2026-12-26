import type {
  ContactsManifestRepository,
  ContactsSnapshotManifest,
  TenantContext,
} from '@wisecom/atlas-types';
import type { PrunableSnapshot } from '@wisecom/atlas-core/services/retention/complete-snapshot-prune-target';
import { full_snapshot_prune_target } from '@wisecom/atlas-core/services/retention/full-snapshot-prune-target';
import type { SnapshotPruneTarget } from '@wisecom/atlas-core/services/retention/snapshot-prune-target';
import { contact_content_keys } from '@/services/shared/contact-content-keys';
import {
  contacts_data_prefix,
  contacts_manifest_prefix,
  contacts_photo_prefix,
} from '@/services/shared/storage-keys';

/** One mailbox's contacts snapshots as the prune sees them, by the mailbox's normalized id. */
export function contacts_prune_target(
  ctx: TenantContext,
  manifests: ContactsManifestRepository,
  mailbox: string,
): SnapshotPruneTarget<PrunableSnapshot<ContactsSnapshotManifest>> {
  return full_snapshot_prune_target({
    label: 'Contacts',
    ctx,
    mailbox_id: mailbox,
    manifests,
    manifest_prefix: contacts_manifest_prefix(mailbox),
    content_prefixes: [contacts_data_prefix(mailbox), contacts_photo_prefix(mailbox)],
    references_of: (manifest) => manifest.entries.flatMap(contact_content_keys),
  });
}
