/**
 * Issue #1216: a bucket that holds backups but no `_meta/dek.enc` lost its data key. This runs each
 * workload's backup through the real SDK container over an in-memory bucket, because what counts is
 * the order across packages: the refusal has to come before the first lease, registry write or Graph read.
 */
import { randomUUID } from 'node:crypto';
import type { Container } from 'inversify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stub_graph_client } from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import * as public_surface from '@/index';
import type { AtlasInstance } from '@/index';
import { createAtlasInstance } from '@/instance-lifecycle/atlas-instance.adapter';

const s3 = vi.hoisted(() => ({ send: vi.fn() }));
const graph = vi.hoisted(() => ({ client: undefined as unknown }));

vi.mock('@/container', async (import_original) => {
  const original = await import_original<{
    create_container_from_config: (...args: unknown[]) => Container;
  }>();
  const { S3_CLIENT_TOKEN } = await import('@wisecom/atlas-s3');
  const { GRAPH_CLIENT_TOKEN } = await import('@wisecom/atlas-m365-graph');
  return {
    create_container_from_config: (...args: unknown[]) => {
      const container = original.create_container_from_config(...args);
      container.rebind(S3_CLIENT_TOKEN).toConstantValue(s3);
      container.rebind(GRAPH_CLIENT_TOKEN).toConstantValue(graph.client);
      return container;
    },
  };
});

const OWNER = randomUUID();
const SITE = `contoso.sharepoint.com,${randomUUID()},${randomUUID()}`;
const READS = new Set([
  'HeadBucketCommand',
  'HeadObjectCommand',
  'GetObjectCommand',
  'ListObjectsV2Command',
]);

interface S3Command {
  readonly constructor: { readonly name: string };
  readonly input: { readonly Prefix?: string };
}

/** Answers for a bucket that holds `keys` and no data key; every other command is refused. */
function answer_from(keys: readonly string[]) {
  return async (cmd: S3Command): Promise<unknown> => {
    if (cmd.constructor.name === 'HeadBucketCommand') return {};
    if (cmd.constructor.name === 'ListObjectsV2Command') {
      const found = keys.filter((key) => key.startsWith(cmd.input.Prefix ?? ''));
      return { Contents: found.map((key) => ({ Key: key })) };
    }
    if (READS.has(cmd.constructor.name)) {
      throw Object.assign(new Error('NoSuchKey'), {
        name: 'NoSuchKey',
        $metadata: { httpStatusCode: 404 },
      });
    }
    throw new Error(`Unexpected write: ${cmd.constructor.name}`);
  };
}

const sent_commands = (): string[] => s3.send.mock.calls.map(([cmd]) => cmd.constructor.name);

describe('a bucket that lost its data key (issue #1216)', () => {
  let atlas: AtlasInstance;
  let graph_urls: () => string[];

  beforeEach(() => {
    const stub = stub_graph_client(() => ({ id: SITE, value: [] }));
    graph.client = stub.client;
    graph_urls = () => stub.calls.map((call) => call.url);
    s3.send.mockReset().mockImplementation(answer_from(['manifests/m/s.json']));
    atlas = createAtlasInstance({
      tenantId: randomUUID(),
      clientId: randomUUID(),
      clientSecret: '<redacted>',
      s3Endpoint: 'http://localhost:9000',
      s3AccessKey: '<redacted>',
      s3SecretKey: '<redacted>',
      encryptionPassphrase: '<redacted>'.repeat(2),
      logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    });
  });

  afterEach(async () => {
    await atlas.dispose();
  });

  it.each<[string, () => Promise<unknown>]>([
    ['outlook', () => atlas.outlook.backup(OWNER)],
    ['onedrive', () => atlas.onedrive.backup(OWNER)],
    ['sharepoint', () => atlas.sharepoint.backup(SITE)],
    ['teams', () => atlas.teams.backup(OWNER)],
    ['contacts', () => atlas.contacts.backup(OWNER)],
    ['calendar', () => atlas.calendar.backup(OWNER)],
  ])('refuses the %s backup, writes nothing and reads no content', async (_name, backup) => {
    await expect(backup()).rejects.toMatchObject({
      name: 'DataKeyMissingError',
      code: 'ATLAS_NOT_FOUND',
      key: '_meta/dek.enc',
      found_key: 'manifests/m/s.json',
    });

    expect(sent_commands().filter((name) => !READS.has(name))).toEqual([]);
    // SharePoint lists the subsites before it opens the bucket; nothing else is asked of Graph.
    expect(graph_urls().filter((url) => !url.includes('/sites?'))).toEqual([]);
  });

  it('is what validate() and listUsers() reject with too', async () => {
    await expect(atlas.validate()).rejects.toBeInstanceOf(public_surface.DataKeyMissingError);
    await expect(atlas.listUsers()).rejects.toBeInstanceOf(public_surface.DataKeyMissingError);
  });

  it('leaves listUsers() undefined for a tenant with no backups', async () => {
    s3.send.mockImplementation(answer_from([]));

    await expect(atlas.listUsers()).resolves.toBeUndefined();
  });
});
