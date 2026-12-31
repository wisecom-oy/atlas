import { generateKeyPairSync, sign } from 'node:crypto';

export interface SelfSignedCertificateOptions {
  readonly key_type?: 'rsa' | 'ec';
  readonly password?: string;
  readonly modulus_length?: number;
}

const SHA256_WITH_RSA = Buffer.from('300d06092a864886f70d01010b0500', 'hex');
const ECDSA_WITH_SHA256 = Buffer.from('300a06082a8648ce3d040302', 'hex');
const COMMON_NAME_OID = Buffer.from('0603550403', 'hex');
const SEQUENCE = 0x30;

/** Creates a throwaway certificate and private key as PEM. Node can parse certificates, not issue them. */
export function create_self_signed_certificate(options: SelfSignedCertificateOptions = {}): {
  readonly certificate: string;
  readonly private_key: string;
} {
  const is_ec = options.key_type === 'ec';
  const { publicKey: public_key, privateKey: private_key } = is_ec
    ? generateKeyPairSync('ec', { namedCurve: 'P-256' })
    : generateKeyPairSync('rsa', { modulusLength: options.modulus_length ?? 2048 });
  const algorithm = is_ec ? ECDSA_WITH_SHA256 : SHA256_WITH_RSA;
  const common_name = der(SEQUENCE, COMMON_NAME_OID, der(0x0c, Buffer.from('atlas-test')));
  const name = der(SEQUENCE, der(0x31, common_name));
  const body = der(
    SEQUENCE,
    der(0x02, Buffer.from([1])),
    algorithm,
    name,
    der(SEQUENCE, utc_time('250101000000Z'), utc_time('491231235959Z')),
    name,
    public_key.export({ type: 'spki', format: 'der' }),
  );
  const signature = der(0x03, Buffer.from([0]), sign('sha256', body, private_key));
  const encryption =
    options.password === undefined ? {} : { cipher: 'aes-256-cbc', passphrase: options.password };
  return {
    certificate: to_pem('CERTIFICATE', der(SEQUENCE, body, algorithm, signature)),
    private_key: private_key.export({ type: 'pkcs8', format: 'pem', ...encryption }).toString(),
  };
}

function utc_time(value: string): Buffer {
  return der(0x17, Buffer.from(value));
}

function der(tag: number, ...parts: readonly Buffer[]): Buffer {
  const content = Buffer.concat(parts);
  if (content.length < 0x80) return Buffer.concat([Buffer.from([tag, content.length]), content]);
  const hex = content.length.toString(16);
  const length = Buffer.from(hex.length % 2 === 0 ? hex : `0${hex}`, 'hex');
  return Buffer.concat([Buffer.from([tag, 0x80 | length.length]), length, content]);
}

function to_pem(label: string, content: Buffer): string {
  const lines = content.toString('base64').match(/.{1,64}/g) ?? [];
  return [`-----BEGIN ${label}-----`, ...lines, `-----END ${label}-----`, ''].join('\n');
}
