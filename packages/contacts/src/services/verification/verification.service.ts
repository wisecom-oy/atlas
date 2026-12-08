import { inject, injectable } from 'inversify';
import type {
  ContactManifestEntry,
  ContactsManifestRepository,
  ContactsSnapshotManifest,
  ContactsVerificationUseCase,
  TenantContextFactory,
  VerificationOptions,
  VerificationResult,
} from '@wisecom/atlas-types';
import {
  CONTACTS_MANIFEST_REPOSITORY_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import {
  verify_full_snapshot,
  type FullSnapshotVerificationTarget,
  type StoredObjectCheck,
} from '@wisecom/atlas-core/services/verification/full-snapshot-verification';

/** The contact body and, when present, its photo, each with the checksum recorded at backup. */
function objects_of(entry: ContactManifestEntry): StoredObjectCheck[] {
  const checks: StoredObjectCheck[] = [{ key: entry.storage_key, checksum: entry.checksum }];
  if (entry.photo_storage_key !== undefined) {
    checks.push({ key: entry.photo_storage_key, checksum: entry.photo_checksum ?? '' });
  }
  return checks;
}

/** Checks every object referenced by a contacts snapshot manifest. */
@injectable()
export class ContactsVerificationService implements ContactsVerificationUseCase {
  private readonly _target: FullSnapshotVerificationTarget<ContactManifestEntry>;

  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(CONTACTS_MANIFEST_REPOSITORY_TOKEN) manifests: ContactsManifestRepository,
  ) {
    this._target = {
      workload: 'contacts',
      find_manifest: (ctx, mailbox, snapshot_id): Promise<ContactsSnapshotManifest | undefined> =>
        manifests.find_by_snapshot(ctx, mailbox, snapshot_id),
      objects_of,
    };
  }

  /** Verifies a snapshot's stored objects against the checksums in its manifest. */
  async verify_contacts_snapshot(
    tenant_id: string,
    mailbox_id: string,
    snapshot_id: string,
    options: VerificationOptions = {},
  ): Promise<VerificationResult> {
    return verify_full_snapshot(
      this._tenant_factory,
      this._target,
      tenant_id,
      mailbox_id,
      snapshot_id,
      options,
    );
  }
}
