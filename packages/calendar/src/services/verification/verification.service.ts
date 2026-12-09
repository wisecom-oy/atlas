import { inject, injectable } from 'inversify';
import type {
  CalendarEventEntry,
  CalendarManifestRepository,
  CalendarSnapshotManifest,
  CalendarVerificationUseCase,
  TenantContextFactory,
  VerificationOptions,
  VerificationResult,
} from '@wisecom/atlas-types';
import {
  CALENDAR_MANIFEST_REPOSITORY_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import {
  verify_full_snapshot,
  type FullSnapshotVerificationTarget,
  type StoredObjectCheck,
} from '@wisecom/atlas-core/services/verification/full-snapshot-verification';

/** The event body and each file attachment, with the checksum recorded at backup. */
function objects_of(entry: CalendarEventEntry): StoredObjectCheck[] {
  return [
    { key: entry.storage_key, checksum: entry.checksum },
    ...(entry.attachments ?? []).map((a) => ({ key: a.storage_key, checksum: a.checksum })),
  ];
}

/** Checks every object referenced by a calendar snapshot manifest. */
@injectable()
export class CalendarVerificationService implements CalendarVerificationUseCase {
  private readonly _target: FullSnapshotVerificationTarget<CalendarEventEntry>;

  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(CALENDAR_MANIFEST_REPOSITORY_TOKEN) manifests: CalendarManifestRepository,
  ) {
    this._target = {
      workload: 'calendar',
      find_manifest: (ctx, mailbox, snapshot_id): Promise<CalendarSnapshotManifest | undefined> =>
        manifests.find_by_snapshot(ctx, mailbox, snapshot_id),
      objects_of,
    };
  }

  /** Verifies a snapshot's stored objects against the checksums in its manifest. */
  async verify_calendar_snapshot(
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
