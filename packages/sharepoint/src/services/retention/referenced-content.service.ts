import { inject, injectable } from 'inversify';
import type {
  ReferencedContentQuery,
  ReferencedContentResult,
  ReferencedContentUseCase,
  TenantContextFactory,
  SharePointManifestRepository,
  SharePointFileVersionIndexRepository,
} from '@wisecom/atlas-types';
import {
  SHAREPOINT_MANIFEST_REPOSITORY_TOKEN,
  SHAREPOINT_FILE_VERSION_INDEX_REPOSITORY_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import { find_referenced_content } from '@wisecom/atlas-core/services/retention/referenced-content-query';
import { normalize_owner_id } from '@wisecom/atlas-core/services/shared/identifier-normalization';
import { sharepoint_prune_target } from '@/services/retention/prune-target';

/** Reports which of a SharePoint site's content objects its stored snapshots reference (issue #1150). */
@injectable()
export class SharePointReferencedContentService implements ReferencedContentUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(SHAREPOINT_MANIFEST_REPOSITORY_TOKEN)
    private readonly _manifests: SharePointManifestRepository,
    @inject(SHAREPOINT_FILE_VERSION_INDEX_REPOSITORY_TOKEN)
    private readonly _indexes: SharePointFileVersionIndexRepository,
  ) {}

  /** Decides from the references this workload's prune keeps content for; reads only. */
  async find_referenced_content(
    tenant_id: string,
    owner_id: string,
    query: ReferencedContentQuery,
  ): Promise<ReferencedContentResult> {
    const owner = normalize_owner_id(owner_id);
    return find_referenced_content(this._tenant_factory, tenant_id, query, (ctx) =>
      sharepoint_prune_target(ctx, this._manifests, this._indexes, owner),
    );
  }
}
