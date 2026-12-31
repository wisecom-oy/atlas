import {
  ClientCertificateCredential,
  ClientSecretCredential,
  type TokenCredential,
} from '@azure/identity';
import type { GraphConfig } from '@wisecom/atlas-core/utils/config';
import { build_graph_credential } from '@wisecom/atlas-core/utils/graph-credential';
import { token_request_policies } from '@/token/graph-token-request-policies';

/**
 * Creates the credential an app signs in with, with its own, empty MSAL token cache. The caller
 * names the resource in `getToken`, so it also serves APIs other than Microsoft Graph (issue #778).
 */
export function create_app_credential(config: GraphConfig): TokenCredential {
  const { client_secret, client_certificate } = build_graph_credential(config);
  const options = { additionalPolicies: token_request_policies() };
  return client_certificate !== undefined
    ? new ClientCertificateCredential(
        config.tenant_id,
        config.client_id,
        { certificate: client_certificate },
        options,
      )
    : new ClientSecretCredential(config.tenant_id, config.client_id, client_secret!, options);
}
