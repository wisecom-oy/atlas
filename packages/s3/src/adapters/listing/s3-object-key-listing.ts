import {
  ListObjectsV2Command,
  type ListObjectsV2CommandOutput,
  type S3Client,
} from '@aws-sdk/client-s3';
import type { StorageKeyPage } from '@wisecom/atlas-types';
import { require_continuation_marker } from '@/adapters/listing/listing-continuation';

/** Which keys one paginated listing keeps, and how many before it stops. */
export interface ObjectKeyListing {
  readonly prefix: string;
  readonly keep: (last_modified: Date | undefined) => boolean;
  readonly limit?: number | undefined;
}

/** Lists the keys under a prefix that `keep` accepts, stopping early once `limit` are found. */
export async function list_object_keys(
  client: S3Client,
  bucket: string,
  listing: ObjectKeyListing,
): Promise<string[]> {
  const { prefix, keep, limit } = listing;
  const keys: string[] = [];
  for await (const response of list_pages(client, bucket, prefix, undefined, limit)) {
    for (const obj of response.Contents ?? []) {
      if (obj.Key && keep(obj.LastModified)) keys.push(obj.Key);
    }
    if (limit !== undefined && keys.length >= limit) return keys.slice(0, limit);
  }
  return keys;
}

/** Streams keys and directory prefixes without collecting the whole listing. */
export async function* list_object_key_pages(
  client: S3Client,
  bucket: string,
  prefix: string,
  delimiter?: string,
): AsyncGenerator<StorageKeyPage> {
  for await (const response of list_pages(client, bucket, prefix, delimiter)) {
    yield {
      keys: (response.Contents ?? []).flatMap((entry) =>
        entry.Key ? [{ key: entry.Key, etag: entry.ETag }] : [],
      ),
      common_prefixes: (response.CommonPrefixes ?? []).flatMap((entry) =>
        entry.Prefix ? [entry.Prefix] : [],
      ),
    };
  }
}

async function* list_pages(
  client: S3Client,
  bucket: string,
  prefix: string,
  delimiter?: string,
  limit?: number,
): AsyncGenerator<ListObjectsV2CommandOutput> {
  let continuation_token: string | undefined;
  do {
    const response: ListObjectsV2CommandOutput = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: continuation_token,
        ...(delimiter !== undefined ? { Delimiter: delimiter } : {}),
        ...(limit !== undefined ? { MaxKeys: Math.min(limit, 1000) } : {}),
      }),
    );
    continuation_token = response.NextContinuationToken;
    if (response.IsTruncated) require_continuation_marker(continuation_token);
    yield response;
  } while (continuation_token);
}
