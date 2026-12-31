import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { create_self_signed_certificate } from '@wisecom/atlas-types/testing/self-signed-certificate';
import { register_tenants_command } from '@/commands/tenant/tenants.command';

vi.mock('dotenv', () => ({ config: vi.fn() }));

const azure_mocks = vi.hoisted(() => ({
  used: [] as string[],
  certificates: [] as string[],
  get_token: vi.fn(),
}));
vi.mock('@azure/identity', () => ({
  ClientSecretCredential: function () {
    azure_mocks.used.push('client secret');
    return { getToken: azure_mocks.get_token };
  },
  ClientCertificateCredential: function (
    _tenant: string,
    _client: string,
    { certificate }: { certificate: string },
  ) {
    azure_mocks.used.push('certificate');
    azure_mocks.certificates.push(certificate);
    return { getToken: azure_mocks.get_token };
  },
}));

vi.mock('@wisecom/atlas-s3', async (import_original) => ({
  ...(await import_original<Record<string, unknown>>()),
  create_s3_client: vi.fn(() => ({ send: vi.fn().mockResolvedValue({}), destroy: vi.fn() })),
}));

const mocks = vi.hoisted(() => {
  const read_secure_config = vi.fn();
  // Records what each locked update persisted; the store itself is never written.
  const write_secure_config = vi.fn();
  return {
    read_secure_config,
    write_secure_config,
    update_secure_config: vi.fn((mutate: (current: object) => object) => {
      const next = mutate(read_secure_config() ?? {});
      write_secure_config(next);
      return next;
    }),
    read_env_overrides: vi.fn(),
    try_load_config_file: vi.fn(),
    secure_config_dir: vi.fn(() => '/tmp/fake-atlas'),
  };
});
vi.mock('@wisecom/atlas-core', async (import_original) => ({
  ...(await import_original<Record<string, unknown>>()),
  ...mocks,
}));

const IDENTITY = {
  tenant_id: '00000000-0000-0000-0000-000000000001',
  client_id: '00000000-0000-0000-0000-000000000002',
};
const SECRET = 'FAKE-client-secret';
const PASSWORD = 'FAKE-key-password';
const S3 = {
  s3_endpoint: 'https://s3.example.invalid',
  s3_access_key: 'FAKE-access-key-id',
  s3_secret_key: 'FAKE-s3-secret',
};
const PEM = create_self_signed_certificate();
const CERTIFICATE = PEM.certificate + PEM.private_key;
const ENCRYPTED = create_self_signed_certificate({ password: PASSWORD });

let directory: string;
let path: string;
let output: string[];

function run(args: string[]): Promise<unknown> {
  const program = new Command();
  program.exitOverride();
  program.option('--profile <name>');
  register_tenants_command(program);
  return program.parseAsync(['tenants', ...args], { from: 'user' });
}

function add(...credential: string[]): Promise<unknown> {
  const identity = ['--tenant-id', IDENTITY.tenant_id, '--client-id', IDENTITY.client_id];
  return run(['add', 'work', ...identity, ...credential]);
}

beforeEach(() => {
  vi.clearAllMocks();
  output = [];
  const capture = (...parts: unknown[]): void => {
    output.push(parts.map(String).join(' '));
  };
  vi.spyOn(console, 'log').mockImplementation(capture);
  vi.spyOn(console, 'info').mockImplementation(capture);
  vi.spyOn(console, 'warn').mockImplementation(capture);
  vi.spyOn(console, 'error').mockImplementation(capture);

  directory = mkdtempSync(join(tmpdir(), 'atlas-tenants-certificate-'));
  path = join(directory, 'app.pem');
  writeFileSync(path, CERTIFICATE, { mode: 0o600 });
  azure_mocks.used.length = 0;
  azure_mocks.certificates.length = 0;
  vi.stubEnv('ATLAS_CLIENT_CERTIFICATE_PATH', '');
  vi.stubEnv('ATLAS_CLIENT_CERTIFICATE_PASSWORD', '');
  azure_mocks.get_token.mockResolvedValue({ token: 'fake' });
  mocks.try_load_config_file.mockReturnValue({});
  mocks.read_secure_config.mockReturnValue({});
  mocks.read_env_overrides.mockReturnValue({});
  process.exitCode = undefined;
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = undefined;
});

describe('atlas tenants add with a certificate (#778)', () => {
  it('saves the certificate and key in the encrypted store and signs in with them', async () => {
    await add('--client-certificate-path', path);

    expect(mocks.write_secure_config).toHaveBeenCalledWith({
      tenants: { work: { ...IDENTITY, client_certificate: CERTIFICATE } },
      active_tenant: 'work',
    });
    expect(azure_mocks.used).toEqual(['certificate']);
    expect(output.join('\n')).toContain(`"${path}" is no longer needed`);
    expect(output.join('\n')).not.toContain('PRIVATE KEY');
    expect(process.exitCode).toBeUndefined();
  });

  it('still asks for the file when Microsoft Entra ID refuses the certificate', async () => {
    azure_mocks.get_token.mockRejectedValue(new Error('AADSTS700027'));

    await add('--client-certificate-path', path);

    expect(output.join('\n')).not.toContain('no longer needed');
    expect(process.exitCode).toBe(1);
  });

  it('decrypts the key with the password and saves no password', async () => {
    writeFileSync(path, ENCRYPTED.certificate + ENCRYPTED.private_key);

    await add('--client-certificate-path', path, '--client-certificate-password', PASSWORD);

    const saved = mocks.write_secure_config.mock.calls[0]![0].tenants.work;
    expect(Object.keys(saved).sort()).toEqual(['client_certificate', 'client_id', 'tenant_id']);
    expect(saved.client_certificate).toContain('-----BEGIN PRIVATE KEY-----');
    expect(output.join('\n')).not.toContain(PASSWORD);
  });

  it('drops the stored client secret when --replace moves a profile to a certificate', async () => {
    mocks.read_secure_config.mockReturnValue({
      tenants: { work: { ...IDENTITY, client_secret: SECRET } },
      active_tenant: 'work',
    });

    await add('--client-certificate-path', path, '--replace');

    expect(mocks.write_secure_config).toHaveBeenCalledWith({
      tenants: { work: { ...IDENTITY, client_certificate: CERTIFICATE } },
      active_tenant: 'work',
    });
  });

  it('drops the stored certificate when --replace moves a profile to a client secret', async () => {
    mocks.read_secure_config.mockReturnValue({
      tenants: { work: { ...IDENTITY, client_certificate: CERTIFICATE } },
      active_tenant: 'work',
    });

    await add('--client-secret', SECRET, '--replace');

    expect(mocks.write_secure_config).toHaveBeenCalledWith({
      tenants: { work: { ...IDENTITY, client_secret: SECRET } },
      active_tenant: 'work',
    });
  });

  it.each([
    ['no credential', [], 'Pass either --client-secret or --client-certificate-path.'],
    [
      'a secret beside a certificate, before it reads the file',
      ['--client-secret', SECRET, '--client-certificate-path', '/nonexistent/app.pem'],
      'Pass either --client-secret or --client-certificate-path.',
    ],
    [
      'a password without a certificate, before it reads stdin',
      ['--client-secret', SECRET, '--client-certificate-password', '-'],
      '--client-certificate-password needs --client-certificate-path.',
    ],
    [
      'a file it cannot read',
      ['--client-certificate-path', '/nonexistent/app.pem'],
      'Cannot read client certificate file "/nonexistent/app.pem"',
    ],
  ])('refuses %s and writes nothing', async (_case, credential, message) => {
    await expect(add(...credential)).rejects.toThrow(message);

    expect(mocks.write_secure_config).not.toHaveBeenCalled();
  });
});

describe('atlas tenants list with a certificate profile (#778)', () => {
  it('names the certificate by thumbprint and prints none of it', async () => {
    const profile = { ...IDENTITY, client_certificate: CERTIFICATE };
    mocks.read_secure_config.mockReturnValue({ tenants: { work: profile } });

    await run(['list']);

    const row = output.find((line) => line.includes(' work'));
    expect(row).toMatch(/certificate [0-9A-F]{40} \(expires 2049-12-31\)/);
    expect(row).not.toContain('secret');
    expect(output.join('\n')).not.toContain('BEGIN');
  });
});

describe('atlas tenants list with both credentials on one profile (#778)', () => {
  it('shows both, so the conflict is visible', async () => {
    const profile = { ...IDENTITY, client_secret: SECRET, client_certificate: CERTIFICATE };
    mocks.try_load_config_file.mockReturnValue({ tenants: { work: profile } });

    await run(['list']);

    expect(output.join('\n')).toMatch(/secret \*{4}cret and certificate [0-9A-F]{40}/);
  });
});

describe('atlas tenants validate with a certificate (#778)', () => {
  it('ignores the environment certificate for a profile it does not apply to', async () => {
    mocks.read_secure_config.mockReturnValue({
      ...S3,
      tenants: {
        work: { ...IDENTITY, client_certificate: CERTIFICATE },
        other: { ...IDENTITY, client_secret: SECRET },
      },
      active_tenant: 'work',
    });
    vi.stubEnv('ATLAS_CLIENT_CERTIFICATE_PATH', '/nonexistent/app.pem');

    await run(['validate', 'other']);

    expect(azure_mocks.used).toEqual(['client secret']);
    expect(process.exitCode).toBeUndefined();
  });

  it('signs in with the certificate of the profile', async () => {
    mocks.read_secure_config.mockReturnValue({
      ...S3,
      tenants: { work: { ...IDENTITY, client_certificate: CERTIFICATE } },
      active_tenant: 'work',
    });

    await run(['validate']);

    expect(azure_mocks.certificates).toEqual([CERTIFICATE]);
    expect(process.exitCode).toBeUndefined();
  });

  it('uses the certificate from the environment in place of the stored secret', async () => {
    mocks.read_secure_config.mockReturnValue({
      ...S3,
      tenants: { work: { ...IDENTITY, client_secret: SECRET } },
      active_tenant: 'work',
    });
    vi.stubEnv('ATLAS_CLIENT_CERTIFICATE_PATH', path);

    await run(['validate']);

    expect(azure_mocks.certificates).toEqual([CERTIFICATE]);
    expect(output.join('\n')).toContain('for this run: ATLAS_CLIENT_CERTIFICATE_PATH.');
    expect(process.exitCode).toBeUndefined();
  });

  it('fails a profile that sets both kinds, as load_config does', async () => {
    mocks.read_secure_config.mockReturnValue({
      ...S3,
      tenants: { work: { ...IDENTITY, client_secret: SECRET, client_certificate: CERTIFICATE } },
      active_tenant: 'work',
    });

    await run(['validate']);

    expect(output.join('\n')).toContain('client_secret and client_certificate are both set');
    expect(azure_mocks.used).toEqual([]);
    expect(process.exitCode).toBe(1);
  });
});
