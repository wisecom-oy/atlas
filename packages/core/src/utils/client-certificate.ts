import { X509Certificate, createPrivateKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ConfigError } from '@wisecom/atlas-types';
import { warn_if_world_readable } from '@/utils/file-permissions';

/** The environment variable that names the PEM file an app signs in with. */
export const CLIENT_CERTIFICATE_ENV_VAR = 'ATLAS_CLIENT_CERTIFICATE_PATH';

const PASSWORD_ENV_VAR = 'ATLAS_CLIENT_CERTIFICATE_PASSWORD';

/** Microsoft Entra ID accepts RSA keys only, and the PS256 token signature needs this many bits. */
const MIN_RSA_BITS = 2048;

/** Longer than any sensible path and shorter than an RSA key in any text encoding. */
const MAX_PATH_LENGTH = 1024;

/**
 * Returns the certificate and its decrypted private key as one PEM string.
 *
 * @throws ConfigError naming `setting_name` when Microsoft Entra ID could not accept the pair.
 */
export function parse_client_certificate(
  pem: string,
  setting_name: string,
  password?: string,
): string {
  const certificate = or_config_error(
    `${setting_name} holds no PEM certificate.`,
    () => new X509Certificate(pem),
  );
  const private_key = or_config_error(
    `${setting_name} holds no private key Atlas can read. Check that it is PEM and that the ` +
      'certificate password is right.',
    () =>
      createPrivateKey({ key: pem, ...(password !== undefined ? { passphrase: password } : {}) }),
  );
  const rsa_bits =
    private_key.asymmetricKeyType === 'rsa'
      ? (private_key.asymmetricKeyDetails?.modulusLength ?? 0)
      : 0;
  if (rsa_bits < MIN_RSA_BITS) {
    throw new ConfigError(`${setting_name} must hold an RSA key of at least ${MIN_RSA_BITS} bits.`);
  }
  if (!certificate.checkPrivateKey(private_key)) {
    throw new ConfigError(
      `${setting_name} holds a private key that does not belong to its first certificate.`,
    );
  }
  return certificate.toString() + private_key.export({ type: 'pkcs8', format: 'pem' }).toString();
}

/** Names a certificate by the thumbprint Microsoft Entra ID lists and its expiry date. */
export function describe_client_certificate(pem: string): string {
  try {
    const { fingerprint, validTo: valid_to } = new X509Certificate(pem);
    const expires = new Date(valid_to).toISOString().slice(0, 10);
    return `certificate ${fingerprint.replaceAll(':', '')} (expires ${expires})`;
  } catch {
    return 'certificate <unreadable>';
  }
}

/** Reads a PEM file and warns when other users can read it too. */
export function read_certificate_file(path: string, setting_name: string): string {
  // Checked before any use of `path`, since a failed read repeats it in the error.
  if (path.includes('-----BEGIN') || path.length > MAX_PATH_LENGTH) {
    throw new ConfigError(`${setting_name} must be a file path, not PEM text.`);
  }
  const pem = or_config_error(`Cannot read client certificate file "${path}".`, () =>
    readFileSync(path, 'utf-8'),
  );
  warn_if_world_readable(path, 'Client certificate file');
  return pem;
}

/** The certificate `ATLAS_CLIENT_CERTIFICATE_PATH` names, or undefined when it is unset. */
export function read_env_client_certificate(): string | undefined {
  const path = process.env[CLIENT_CERTIFICATE_ENV_VAR] || undefined;
  const password = process.env[PASSWORD_ENV_VAR] || undefined;
  if (path !== undefined) {
    if (process.env['ATLAS_CLIENT_SECRET']) {
      throw new ConfigError(
        `ATLAS_CLIENT_SECRET and ${CLIENT_CERTIFICATE_ENV_VAR} are both set. Keep one of them.`,
      );
    }
    return parse_client_certificate(
      read_certificate_file(path, CLIENT_CERTIFICATE_ENV_VAR),
      CLIENT_CERTIFICATE_ENV_VAR,
      password,
    );
  }
  if (password === undefined) return undefined;
  throw new ConfigError(`${PASSWORD_ENV_VAR} needs ${CLIENT_CERTIFICATE_ENV_VAR}.`);
}

function or_config_error<T>(message: string, read: () => T): T {
  try {
    return read();
  } catch (cause) {
    throw new ConfigError(message, { cause });
  }
}
