import type {
  ReferencedContentSdkOptions,
  ReferencedContentSdkResult,
  ReferencedContentUseCase,
} from '@wisecom/atlas-types';
import { camelize } from '@wisecom/atlas-types/public/case-convert';
import { adapt_referenced_content_options } from '@/operation-inputs/referenced-content-options';

/** The `findReferencedContent` method every workload API carries. */
export interface ReferencedContentApi {
  findReferencedContent(
    ownerId: string,
    options: ReferencedContentSdkOptions,
  ): Promise<ReferencedContentSdkResult>;
}

/** What the method reads: the tenant and the workload's referenced content use case. */
export interface ReferencedContentApiScope {
  readonly tenant_id: string;
  readonly referenced_content: ReferencedContentUseCase;
}

/**
 * Builds a workload API's `findReferencedContent` method. The owner id is taken as the storage keys
 * spell it. An address is not resolved: that asks Microsoft Graph and may record the user in the
 * bucket, and this method must work on a bucket Atlas never writes to.
 */
export function build_referenced_content_api(
  { tenant_id, referenced_content }: ReferencedContentApiScope,
  namespace: string,
  storage_owner_id: (owner: string) => string = (owner) => owner,
): ReferencedContentApi {
  return {
    async findReferencedContent(owner, options) {
      const query = adapt_referenced_content_options(options, `${namespace}.findReferencedContent`);
      return camelize(
        await referenced_content.find_referenced_content(tenant_id, storage_owner_id(owner), query),
      );
    },
  };
}
