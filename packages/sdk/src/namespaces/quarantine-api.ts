import type { QuarantineUseCase, SdkQuarantineResult } from '@wisecom/atlas-types';
import { camelize } from '@wisecom/atlas-types/public/case-convert';

/** The `quarantine` method every workload API carries. */
export interface QuarantineApi {
  quarantine(storageKey: string): Promise<SdkQuarantineResult>;
}

/** What the quarantine method reads: the tenant and the workload's quarantine use case. */
export interface QuarantineApiScope {
  readonly tenant_id: string;
  readonly quarantine: QuarantineUseCase;
}

/** Builds a workload API's `quarantine` method over that workload's quarantine use case. */
export function build_quarantine_api(scope: QuarantineApiScope): QuarantineApi {
  const { tenant_id, quarantine } = scope;
  return {
    async quarantine(storage_key) {
      return camelize(await quarantine.quarantine_unreadable_object(tenant_id, storage_key));
    },
  };
}
