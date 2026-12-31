import { describe, expect, it, vi } from 'vitest';
import type * as AtlasCoreModule from '@wisecom/atlas-core';
import { ATLAS_CONFIG_TOKEN, type AtlasConfig, type GraphConfig } from '@wisecom/atlas-core';
import { create_self_signed_certificate } from '@wisecom/atlas-types/testing/self-signed-certificate';
import { compose_target_container } from '@/container';

const load_tenant_profile = vi.hoisted(() => vi.fn());

vi.mock('@wisecom/atlas-core', async (import_original) => ({
  ...(await import_original<typeof AtlasCoreModule>()),
  load_tenant_profile,
}));

const STORAGE = {
  s3_endpoint: 'https://s3.example.invalid',
  s3_access_key: '<redacted>',
  s3_secret_key: '<redacted>',
  s3_region: 'us-east-1',
  encryption_passphrase: '<redacted>',
};
const PEM = create_self_signed_certificate();
const SECRET_APP: GraphConfig = {
  tenant_id: '00000000-0000-0000-0000-000000000001',
  client_id: '00000000-0000-0000-0000-000000000002',
  client_secret: '<redacted>',
};
const CERTIFICATE_APP: GraphConfig = {
  tenant_id: '00000000-0000-0000-0000-000000000003',
  client_id: '00000000-0000-0000-0000-000000000004',
  client_certificate: PEM.certificate + PEM.private_key,
};

describe('compose_target_container (#778)', () => {
  it.each([
    ['a certificate source and a secret target', CERTIFICATE_APP, SECRET_APP],
    ['a secret source and a certificate target', SECRET_APP, CERTIFICATE_APP],
  ])('keeps only the target credential for %s', (_case, source, target) => {
    load_tenant_profile.mockReturnValue(target);

    const container = compose_target_container({ ...STORAGE, ...source }, 'destination');

    expect(container.get<AtlasConfig>(ATLAS_CONFIG_TOKEN)).toEqual({ ...STORAGE, ...target });
  });
});
