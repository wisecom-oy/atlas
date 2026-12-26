import type { S3Client } from '@aws-sdk/client-s3';
import { StorageFullError, StorageUnavailableError } from '@wisecom/atlas-types';
import { is_storage_capacity_refusal } from '@wisecom/atlas-core/services/shared/error-classification/storage-full';
import { is_unanswered_request } from '@wisecom/atlas-core/services/shared/error-classification/unanswered-request';

/** The attempts the SDK records on an error it gives up with. */
interface AttemptedRequestFields {
  readonly $metadata?: { readonly attempts?: number };
}

/**
 * Translates explicit capacity refusals and requests the backend never answered, keeping the
 * SDK error as the cause (issues #916 and #924). An answer cut off in its body arrives here as a
 * `StorageUnavailableError` of one attempt and leaves with the attempts the request made (#1236).
 *
 * Registered first at the `initialize` step, so it wraps the retry loop and every middleware added
 * after it, including the storage request observer, which still sees the SDK's own error. Other
 * HTTP answers and cancelled requests pass through unchanged.
 */
export function translate_storage_failures(client: S3Client): void {
  client.middlewareStack.add(
    (next, context) =>
      async (args): ReturnType<typeof next> => {
        try {
          return await next(args);
        } catch (err) {
          if (is_storage_capacity_refusal(err)) throw new StorageFullError({ cause: err });
          const cut_off = err instanceof StorageUnavailableError;
          if (!cut_off && !is_unanswered_request(err)) throw err;
          const command = String(context['commandName'] ?? 'request').replace(/Command$/, '');
          const attempts = (err as AttemptedRequestFields).$metadata?.attempts ?? 1;
          const cause = cut_off ? (err.cause as Error) : err;
          throw new StorageUnavailableError(
            `S3 ${command} got no ${cut_off ? 'complete ' : ''}answer from the storage endpoint ` +
              `after ${attempts} attempt(s): ${cause.message}`,
            attempts,
            { cause },
          );
        }
      },
    { step: 'initialize', priority: 'high', name: 'atlasStorageUnavailable' },
  );
}
