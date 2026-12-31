import { X509Certificate, constants, verify } from 'node:crypto';
import type * as AzureIdentity from '@azure/identity';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { create_self_signed_certificate } from '@wisecom/atlas-types/testing/self-signed-certificate';
import { create_app_credential } from '@/token/app-credential';
import { token_request_policies } from '@/token/graph-token-request-policies';

type HttpClient = NonNullable<AzureIdentity.ClientSecretCredentialOptions['httpClient']>;

const entra = vi.hoisted(() => ({ bodies: [] as URLSearchParams[] }));

vi.mock('@/token/graph-token-request-policies', () => ({ token_request_policies: vi.fn() }));

// The real credentials against a fake Entra ID, so the assertion checked is the one it would receive.
vi.mock('@azure/identity', async (import_original) => {
  const actual = await import_original<typeof AzureIdentity>();
  const content_type = { 'content-type': 'application/json' };
  const headers = Object.assign(new Map(Object.entries(content_type)), {
    toJSON: () => content_type,
  });
  const http_client = {
    sendRequest: (request: { body?: unknown }) => {
      entra.bodies.push(new URLSearchParams(String(request.body)));
      return Promise.resolve({
        request,
        status: 200,
        headers,
        bodyAsText: '{"token_type":"Bearer","expires_in":3599,"access_token":"issued-token"}',
      });
    },
  } as unknown as HttpClient;
  return {
    ...actual,
    ClientSecretCredential: class extends actual.ClientSecretCredential {
      constructor(
        tenant: string,
        client: string,
        secret: string,
        options: AzureIdentity.ClientSecretCredentialOptions,
      ) {
        super(tenant, client, secret, { ...options, httpClient: http_client });
      }
    },
    ClientCertificateCredential: class extends actual.ClientCertificateCredential {
      constructor(
        tenant: string,
        client: string,
        certificate: AzureIdentity.ClientCertificatePEMCertificate,
        options: AzureIdentity.ClientCertificateCredentialOptions,
      ) {
        super(tenant, client, certificate, { ...options, httpClient: http_client });
      }
    },
  };
});

const IDENTITY = {
  tenant_id: '00000000-0000-0000-0000-000000000001',
  client_id: '00000000-0000-0000-0000-000000000002',
};
const PEM = create_self_signed_certificate();
const CERTIFICATE_APP = { ...IDENTITY, client_certificate: PEM.certificate + PEM.private_key };

function is_signed_by(body: URLSearchParams, certificate: string): boolean {
  const [header, payload, signature] = (body.get('client_assertion') ?? '').split('.');
  return verify(
    'sha256',
    Buffer.from(`${header}.${payload}`),
    {
      key: new X509Certificate(certificate).publicKey,
      padding: constants.RSA_PKCS1_PSS_PADDING,
      saltLength: 32,
    },
    Buffer.from(signature ?? '', 'base64url'),
  );
}

beforeEach(() => {
  entra.bodies.length = 0;
  vi.mocked(token_request_policies).mockReturnValue([]);
});

describe('create_app_credential (#778)', () => {
  it('sends the client secret when the config holds one', async () => {
    const credential = create_app_credential({ ...IDENTITY, client_secret: 'FAKE-client-secret' });

    await expect(
      credential.getToken('https://graph.microsoft.com/.default'),
    ).resolves.toMatchObject({ token: 'issued-token' });

    expect(entra.bodies[0]!.get('client_secret')).toBe('FAKE-client-secret');
    expect(entra.bodies[0]!.has('client_assertion')).toBe(false);
  });

  it('signs the token request with the certificate key and never sends the key', async () => {
    await create_app_credential(CERTIFICATE_APP).getToken('https://graph.microsoft.com/.default');

    expect(is_signed_by(entra.bodies[0]!, PEM.certificate)).toBe(true);
    expect(is_signed_by(entra.bodies[0]!, create_self_signed_certificate().certificate)).toBe(
      false,
    );
    expect(entra.bodies[0]!.toString()).not.toContain('PRIVATE');
  });

  it.each([
    ['client secret', { ...IDENTITY, client_secret: '<redacted>' }],
    ['certificate', CERTIFICATE_APP],
  ])('runs the abortable token request policies for a %s (#875, #889)', async (_kind, config) => {
    const record = vi.fn((request, next) => next(request));
    vi.mocked(token_request_policies).mockReturnValue([
      { policy: { name: 'recorder', sendRequest: record }, position: 'perCall' },
    ]);

    await create_app_credential(config).getToken('https://graph.microsoft.com/.default');

    expect(record).toHaveBeenCalledOnce();
  });

  it('requests a token for whichever resource the caller names', async () => {
    const scope = 'https://contoso.sharepoint.com/.default';

    await create_app_credential(CERTIFICATE_APP).getToken(scope);

    expect(entra.bodies[0]!.get('scope')).toContain(scope);
  });
});
