import { IncomingMessage } from 'node:http';
import type { S3Client } from '@aws-sdk/client-s3';
import { IdleBoundedBody } from '@/adapters/response-body/idle-bounded-body';

/** The one field of the SDK's HTTP response this middleware replaces. */
interface ResponseWithBody {
  body?: unknown;
}

/**
 * Bounds the body of every response `client` receives, because the SDK's `socketTimeout` stops
 * watching when the headers arrive (issue #1236).
 *
 * It sits next to the HTTP handler, below the checksum validation and the deserializer, so one
 * place covers a downloaded object, a listing, a bulk delete result, a copy result and an error
 * document alike. The SDK reads all but the first inside its retry loop, which retries the failure.
 */
export function bound_response_bodies(client: S3Client, idle_timeout_ms: number): void {
  client.middlewareStack.add(
    (next, context) =>
      async (args): ReturnType<typeof next> => {
        const result = await next(args);
        const response = result.response as ResponseWithBody;
        if (response.body instanceof IncomingMessage) {
          const command = String(context['commandName'] ?? 'request').replace(/Command$/, '');
          response.body = new IdleBoundedBody(response.body, idle_timeout_ms, command).stream;
        }
        return result;
      },
    { step: 'deserialize', priority: 'low', name: 'atlasResponseBodyLimit' },
  );
}
