import { ConfigError } from '@wisecom/atlas-types';
import { parse_client_certificate } from '@/utils/client-certificate';
import type { GraphConfig } from '@/utils/config';

/** The two ways an app can sign in. A config holds one of them. */
export type GraphCredential = Pick<GraphConfig, 'client_secret' | 'client_certificate'>;

type CredentialNames = Readonly<Record<keyof GraphCredential, string>>;

const CONFIG_FIELD_NAMES: CredentialNames = {
  client_secret: 'client_secret',
  client_certificate: 'client_certificate',
};

/** Whether `source` holds a client secret or a certificate. */
export function has_graph_credential(source: Partial<GraphConfig>): boolean {
  return Boolean(source.client_secret) || Boolean(source.client_certificate);
}

/**
 * Lays `higher` over `lower` field by field, except that a credential in `higher` replaces either
 * kind in `lower`, so one app's certificate never stays beside another app's secret.
 */
export function merge_graph_sources<L extends Partial<GraphConfig>, H extends Partial<GraphConfig>>(
  lower: L,
  higher: H,
): Omit<L, keyof GraphCredential> & H {
  if (!has_graph_credential(higher)) return { ...lower, ...higher };
  const { client_secret: _secret, client_certificate: _certificate, ...rest } = lower;
  return { ...rest, ...higher };
}

/**
 * Returns the one credential `values` holds, with a certificate checked and its key decrypted.
 *
 * @throws ConfigError naming the settings through `names` when it holds both kinds or neither.
 */
export function build_graph_credential(
  values: Partial<GraphConfig>,
  names: CredentialNames = CONFIG_FIELD_NAMES,
  certificate_password?: string,
): GraphCredential {
  const client_secret = values.client_secret || undefined;
  const client_certificate = values.client_certificate || undefined;
  if (client_secret !== undefined && client_certificate !== undefined) {
    throw new ConfigError(
      `${names.client_secret} and ${names.client_certificate} are both set. Keep one of them.`,
    );
  }
  if (client_certificate !== undefined) {
    return {
      client_certificate: parse_client_certificate(
        client_certificate,
        names.client_certificate,
        certificate_password,
      ),
    };
  }
  if (certificate_password !== undefined) {
    throw new ConfigError(`A certificate password needs ${names.client_certificate}.`);
  }
  if (client_secret !== undefined) return { client_secret };
  throw new ConfigError(`${names.client_secret} or ${names.client_certificate} is required.`);
}
