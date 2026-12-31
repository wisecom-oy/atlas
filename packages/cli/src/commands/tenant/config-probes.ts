import { ListBucketsCommand } from '@aws-sdk/client-s3';
import type { GraphConfig, S3Config } from '@wisecom/atlas-core';
import { has_graph_credential, logger } from '@wisecom/atlas-core';
import { create_app_credential } from '@wisecom/atlas-m365-graph';
import { create_s3_client } from '@wisecom/atlas-s3';

const S3_FIELDS = ['s3_endpoint', 's3_access_key', 's3_secret_key'] as const;

/**
 * Requests a Graph token with the client credentials; logs the outcome. The optional profile
 * name is put in the log lines so a validate run over several profiles stays readable.
 */
export async function probe_graph(
  config: Partial<GraphConfig>,
  profile?: string,
): Promise<boolean> {
  const label = profile === undefined ? 'Microsoft Graph' : `Microsoft Graph [${profile}]`;
  const { tenant_id, client_id } = config;
  if (tenant_id === undefined || client_id === undefined || !has_graph_credential(config)) {
    logger.warn(`${label}: credentials incomplete -- add them with "atlas tenants add"`);
    return false;
  }
  try {
    const credential = create_app_credential({ ...config, tenant_id, client_id });
    await credential.getToken('https://graph.microsoft.com/.default');
    logger.success(`${label}: token acquired (tenant and credentials valid)`);
    return true;
  } catch (err) {
    logger.error(`${label} validation failed: ${(err as Error).message}`);
    return false;
  }
}

/** The S3 settings as a complete config, or undefined (with a warning) when one is missing. */
export function complete_s3_config(config: Partial<S3Config>): S3Config | undefined {
  if (!S3_FIELDS.every((f) => config[f] !== undefined)) {
    logger.warn('S3 settings incomplete -- set s3.endpoint, s3.access-key, s3.secret-key');
    return undefined;
  }
  return {
    s3_endpoint: config.s3_endpoint as string,
    s3_access_key: config.s3_access_key as string,
    s3_secret_key: config.s3_secret_key as string,
    s3_region: config.s3_region ?? 'us-east-1',
  };
}

/** Lists buckets on the configured S3 endpoint; logs the outcome. */
export async function probe_s3(config: Partial<S3Config>): Promise<boolean> {
  const complete = complete_s3_config(config);
  if (complete === undefined) return false;
  const client = create_s3_client(complete);
  try {
    await client.send(new ListBucketsCommand({}));
    logger.success('S3: endpoint reachable and credentials accepted');
    return true;
  } catch (err) {
    logger.error(`S3 validation failed: ${(err as Error).message}`);
    return false;
  } finally {
    client.destroy();
  }
}
