import { inspect } from 'node:util';
import { logger } from '@wisecom/atlas-core';
import { is_storage_capacity_refusal } from '@wisecom/atlas-core/services/shared/error-classification/storage-full';
import { is_tls_certificate_failure } from '@wisecom/atlas-core/services/shared/error-classification/tls-certificate-failure';
import {
  AtlasError,
  DataKeyMissingError,
  GraphUnavailableError,
  SnapshotChainGapError,
  StorageFullError,
  UnreadableObjectsError,
  UnreadableStateError,
  type AtlasErrorCode,
} from '@wisecom/atlas-types';
import { log_chain_gap_hint } from '@/command-chain-gap';
import { log_quarantine_hint, log_state_object_hint } from '@/command-unreadable-objects';

const ATLAS_EXIT_CODES = {
  ATLAS_AUTH_DENIED: 4,
  ATLAS_MAILBOX_NOT_LICENSED: 4,
  ATLAS_NOT_FOUND: 7,
  ATLAS_THROTTLED: 3,
  ATLAS_WRONG_PASSPHRASE: 5,
  ATLAS_OBJECT_LOCK_RETAINED: 8,
  ATLAS_STORAGE_FAILURE: 1,
  // Its own category rather than 1: the bytes are intact and the command cannot proceed, so a
  // script should stop re-running it and reach for `save` instead (issue #411).
  ATLAS_CONTENT_UNREADABLE: 9,
  ATLAS_CONFIG_INVALID: 6,
  // Written by a newer Atlas: rerunning cannot help, upgrading does. Same category as unreadable.
  ATLAS_FORMAT_UNSUPPORTED: 9,
  // Exit 10 belonged to ATLAS_KEY_CONFLICT, which only `rehydrate` raised and which went with it
  // (#769). It stays unassigned: the codes after it keep their numbers, and a script that branched
  // on 10 never matches a different failure.
  // Newer snapshots depend on the one asked for. Rerunning is refused the same way until they are
  // deleted first, so it is an operator decision, not a retry (issue #704).
  ATLAS_SNAPSHOT_NOT_NEWEST: 11,
  // Atlas refused to store a metadata object it built wrongly. Nothing was written, so the run
  // failed like any other and a rerun starts from the previous cursor: the general failure code.
  ATLAS_WRITE_REFUSED: 1,
  // Another operation holds the mailbox, drive owner, site or team. Nothing was committed, and a
  // rerun succeeds once that operation ends or its lease expires, so a scheduler can tell "try
  // again later" from a failure (issue #623).
  ATLAS_OWNER_BUSY: 12,
  // Graph refused one site, drive or owner, not for a missing grant. Rerunning returns the same answer,
  // so it is an operator decision like a missing grant, not a retry (issue #772).
  ATLAS_ACCESS_REFUSED: 4,
  // Graph kept failing with 5xx, network errors or timeouts through the whole retry budget: the
  // same transient category as an exhausted throttle (issue #773).
  ATLAS_GRAPH_UNAVAILABLE: 3,
  // The storage backend never answered through every attempt: it timed out or the connection
  // failed. Transient like an unavailable Graph, so a scheduler retries later (issue #924).
  ATLAS_STORAGE_UNAVAILABLE: 3,
  ATLAS_STORAGE_FULL: 13,
  // A unit listing ended short of the count Graph reported. Nothing was written and every unit
  // kept its checkpoint: an incomplete run, the same category as a failed folder (issue #853).
  ATLAS_LISTING_INCOMPLETE: 2,
} satisfies Record<AtlasErrorCode, number>;

const NETWORK_CODES: Readonly<Record<string, true>> = {
  ECONNREFUSED: true,
  ECONNRESET: true,
  ETIMEDOUT: true,
  ENOTFOUND: true,
  EAI_AGAIN: true,
  EHOSTUNREACH: true,
  ENETUNREACH: true,
  EPIPE: true,
  UND_ERR_CONNECT_TIMEOUT: true,
  UND_ERR_HEADERS_TIMEOUT: true,
  UND_ERR_BODY_TIMEOUT: true,
  UND_ERR_SOCKET: true,
};
// The Graph statuses `with_graph_retry` repeats (`graph-retryable-status.ts` in m365-graph). One
// that reaches here unwrapped, such as a 408 after a write that is sent once, is still transient.
const RETRYABLE_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504, 509]);
// The throttle statuses among them: Graph's 429 and SharePoint's 509 Bandwidth Limit Exceeded.
const THROTTLE_STATUS_CODES = new Set([429, 509]);

type ErrorFields = Record<string, unknown>;

/** Reports a fatal command failure and selects its v5 exit category without parsing prose. */
export function handle_fatal_error(err: unknown): void {
  const chain = error_chain(err);
  const capacity = chain.find((error) => error instanceof StorageFullError);
  const raw_capacity = capacity ? undefined : chain.find(is_storage_capacity_refusal);
  const atlas_error =
    capacity ??
    (raw_capacity
      ? new StorageFullError({ cause: raw_capacity })
      : chain.find((error) => error instanceof AtlasError));
  const statuses = chain.map(http_status);
  const atlas_code = atlas_error?.code ?? transport_atlas_code(statuses);
  const network_error = chain.some(is_transport_failure);
  process.exitCode = failure_exit_code(statuses, atlas_code, network_error);

  logger.error(
    atlas_error instanceof StorageFullError
      ? atlas_error.message
      : err instanceof Error
        ? err.message
        : String(err),
  );
  if (atlas_code) logger.error(`  Atlas code: ${atlas_code}`);
  if (atlas_error) log_remediation(atlas_error);
  for (const [index, error] of chain.entries()) {
    if (index > 0 && typeof error.message === 'string') {
      logger.error(`  Cause: ${error.message}`);
    }
    log_transport_details(error);
  }
  if (network_error) log_connection_hint(chain);
  if (is_tls_certificate_failure(err)) log_certificate_hint();
  if (process.env.DEBUG && chain[0]?.stack) logger.error(String(chain[0].stack));
}

function error_chain(err: unknown): ErrorFields[] {
  const chain: ErrorFields[] = [];
  const seen = new Set<object>();
  while (err !== null && typeof err === 'object' && !seen.has(err)) {
    seen.add(err);
    const fields = err as ErrorFields;
    chain.push(fields);
    err = fields.cause;
  }
  return chain;
}

/**
 * A connection that failed, or a request that timed out, before any HTTP answer. A
 * `StorageUnavailableError` counts too, so a broad `StorageError` wrapping one still exits 3, and
 * so does an exhausted Graph call whose last attempt got no response (issue #899).
 */
function is_transport_failure(error: ErrorFields): boolean {
  if (error instanceof GraphUnavailableError) return error.status_code === undefined;
  if (error instanceof AtlasError) return error.code === 'ATLAS_STORAGE_UNAVAILABLE';
  if (typeof error.code === 'string' && NETWORK_CODES[error.code] === true) return true;
  return error.name === 'TimeoutError' && http_status(error) === 0;
}

function failure_exit_code(
  statuses: number[],
  atlas_code: AtlasErrorCode | undefined,
  network_error: boolean,
): number {
  // A specific Atlas classification wins over incidental transport details. StorageError is
  // deliberately broad, so its cause can still identify a permission or transient failure.
  if (atlas_code && atlas_code !== 'ATLAS_STORAGE_FAILURE') {
    return ATLAS_EXIT_CODES[atlas_code];
  }
  if (statuses.some((status) => status === 401 || status === 403)) return 4;
  if (statuses.includes(404)) return 7;
  if (network_error || statuses.some((status) => RETRYABLE_STATUS_CODES.has(status))) {
    return 3;
  }
  return 1;
}

function transport_atlas_code(statuses: number[]): AtlasErrorCode | undefined {
  if (statuses.some((status) => status === 401 || status === 403)) return 'ATLAS_AUTH_DENIED';
  if (statuses.includes(404)) return 'ATLAS_NOT_FOUND';
  if (statuses.some((status) => THROTTLE_STATUS_CODES.has(status))) return 'ATLAS_THROTTLED';
  return undefined;
}

function http_status(error: ErrorFields): number {
  const metadata = error.$metadata;
  const status =
    error.statusCode ??
    error.status ??
    (metadata !== null && typeof metadata === 'object'
      ? (metadata as ErrorFields).httpStatusCode
      : undefined);
  return typeof status === 'number' ? status : 0;
}

function log_transport_details(error: ErrorFields): void {
  const status = http_status(error);
  if (status) logger.error(`  HTTP status: ${status}`);
  if (!(error instanceof AtlasError) && typeof error.code === 'string') {
    logger.error(`  Transport code: ${error.code}`);
  }
  if (!(error instanceof AtlasError) && typeof error.name === 'string') {
    logger.error(`  Error name: ${error.name}`);
  }
  if (error.body !== undefined) {
    logger.error(`  Body: ${inspect(error.body, { depth: 4, colors: false })}`);
  }
}

function log_remediation(error: AtlasError): void {
  if (error instanceof StorageFullError && error.failed_owner !== undefined) {
    logger.error(`  Stopped at: ${error.failed_owner}`);
  }
  if (error instanceof StorageFullError && error.unattempted_owners.length > 0) {
    logger.error(`  Owners not attempted (${error.unattempted_owners.length}):`);
    for (const owner of error.unattempted_owners) logger.error(`    ${owner}`);
  }
  if (error instanceof SnapshotChainGapError) log_chain_gap_hint();
  else if (error instanceof UnreadableObjectsError) log_quarantine_hint(error.unreadable_keys);
  if (error instanceof UnreadableStateError) log_state_object_hint(error);
  if (error.code === 'ATLAS_WRONG_PASSPHRASE') {
    logger.error(
      'Use the original encryption passphrase for this tenant. Do not replace or pad it, or ' +
        'delete the wrapped data key. If the passphrase is correct, investigate possible corruption.',
    );
  }
  if (error instanceof DataKeyMissingError) {
    logger.error(
      'Do not purge the bucket while the key may still be recovered. See ' +
        'docs/troubleshooting.md, "Missing data key", for the recovery steps.',
    );
  }
  if (error.code === 'ATLAS_THROTTLED') {
    const retry_after_ms = (error as AtlasError & { retry_after_ms?: unknown }).retry_after_ms;
    if (typeof retry_after_ms === 'number' && Number.isFinite(retry_after_ms)) {
      logger.error(`  Retry after: ${retry_after_ms} ms`);
    }
  }
}

function log_connection_hint(chain: ErrorFields[]): void {
  const is_storage = chain.some(
    (error) =>
      (error instanceof AtlasError &&
        (error.code === 'ATLAS_STORAGE_FAILURE' || error.code === 'ATLAS_STORAGE_UNAVAILABLE')) ||
      (error.$metadata !== null && typeof error.$metadata === 'object'),
  );
  if (is_storage) {
    logger.error('Cannot connect to S3. Check the configured endpoint and S3 service.');
    logger.error('  If using the bundled storage: cd docker && docker compose up -d');
  } else {
    logger.error('Cannot reach the remote service. Check DNS, network connectivity and endpoints.');
  }
}

/**
 * A certificate that failed verification is not retried and needs a person: usually a proxy that
 * inspects TLS with its own certificate authority, or an expired or mismatched certificate.
 */
function log_certificate_hint(): void {
  logger.error(
    'The TLS certificate of the remote service did not verify. If a proxy inspects TLS, add its ' +
      'CA certificate with NODE_EXTRA_CA_CERTS. Do not disable certificate validation.',
  );
}
