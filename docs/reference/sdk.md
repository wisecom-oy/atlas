---
description: 'Typed reference for @wisecom/atlas-sdk: configuration, every workload method with its options and results, progress, cancellation, and errors.'
---

# SDK reference

`@wisecom/atlas-sdk` embeds Atlas in a Node.js application: multi-tenant services, custom schedulers, portals, and automation that needs typed control over backup, restore, save, and verification. It bundles every internal module, so one install is enough. For shell use, see [CLI commands](/reference/cli).

```bash
npm add @wisecom/atlas-sdk
```

The SDK requires Node.js 22.8 or later. `await using` needs TypeScript 5.2 or later.

## Quick start

```ts
import { createAtlasInstance } from '@wisecom/atlas-sdk';

await using atlas = createAtlasInstance({
  tenantId: '<tenant-id>',
  clientId: '<client-id>',
  clientSecret: '<client-secret>',
  s3Endpoint: 'https://s3.example.com',
  s3AccessKey: '<access-key>',
  s3SecretKey: '<secret-key>',
  encryptionPassphrase: '<encryption-passphrase>',
});

const result = await atlas.outlook.backup('user@example.com');
console.log(result.snapshot.id, result.summary.stored);
```

Without `await using`, call `atlas.dispose()` in a `finally` block. See [Instance lifecycle](#instance-lifecycle).

The API is grouped by workload (`atlas.outlook`, `atlas.onedrive`, `atlas.sharepoint`, `atlas.teams`, `atlas.contacts`, `atlas.calendar`), with tenant-wide methods such as `getBucketStats`, `getStorageUsage`, and `rewrapDataKey` on the instance itself.

## Configuration

`createAtlasInstance(config)` takes every setting explicitly. The SDK reads nothing from the environment, `.env`, or config files (the CLI, `@wisecom/atlas-cli`, does), so a stale file or another tenant's configuration can never select credentials.

| Option                  | Type                                   | Required | Description                                                                                                                                                                                             |
| ----------------------- | -------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenantId`              | `string`                               | Yes      | Microsoft Entra tenant ID. Bound at creation, so every call stays in this tenant                                                                                                                        |
| `clientId`              | `string`                               | Yes      | Application (client) ID of the app registration                                                                                                                                                         |
| `clientSecret`          | `string`                               | One of   | Client secret of the app registration. Mutually exclusive with `clientCertificate`                                                                                                                                                                   |
| `clientCertificate` | `string` | One of | PEM text of a certificate and its RSA private key, not a file path. Mutually exclusive with `clientSecret`. See [Certificates](/azure-ad-setup#certificates) |
| `clientCertificatePassword` | `string` | No | Password of the private key in `clientCertificate`, when it is encrypted |
| `s3Endpoint`            | `string`                               | Yes      | Absolute HTTP or HTTPS URL with no embedded credentials, query, or fragment. Use HTTPS across untrusted networks                                                                                        |
| `s3AccessKey`           | `string`                               | Yes      | S3 access key                                                                                                                                                                                           |
| `s3SecretKey`           | `string`                               | Yes      | S3 secret key                                                                                                                                                                                           |
| `s3Region`              | `string`                               | No       | S3 region. Default `us-east-1`                                                                                                                                                                          |
| `s3Bucket`              | `string`                               | No       | Bucket to use instead of `atlas-{tenantId}`. Bound to `tenantId` and never created. See [Bucket override](#bucket-override)                                                                             |
| `s3ConnectionTimeoutMs` | `number`                               | No       | Milliseconds for the TCP connection to the S3 endpoint to open, 1000 to 600000, or `0` for none. Default `10000`. See [S3 timeouts and retries](/self-hosting/storage#s3-timeouts-and-retries)          |
| `s3IdleTimeoutMs`       | `number`                               | No       | Milliseconds an S3 request's socket may stay silent before the attempt is cut off, also while the answer is downloaded, 1000 to 3600000, or `0` for none. Default `300000`                              |
| `s3MaxAttempts`         | `number`                               | No       | Attempts per S3 request, the first one included, 1 to 10. Default `3`                                                                                                                                   |
| `encryptionPassphrase`  | `string`                               | Yes      | Protects the tenant's data key. At least 14 UTF-8 bytes. Must match the passphrase of existing backups                                                                                                  |
| `logger`                | `LogSink`                              | No       | Receives SDK log lines. The SDK is silent without it. See [Logging](#logging)                                                                                                                           |
| `onStorageRequest`      | `(event: StorageRequestEvent) => void` | No       | Receives one event per S3 request. See [Storage request events](#storage-request-events)                                                                                                                |
| `throttleCoordinator`   | `ThrottleCoordinator`                  | No       | Shares Microsoft Graph throttling cooldowns between processes. See [Sharing throttle cooldowns](#sharing-throttle-cooldowns)                                                                            |
| `ownerExclusion`        | `OwnerExclusion`                       | No       | Replaces the storage owner lease with your own exclusion, for a backend without conditional writes. See [Exclusion supplied by the host](#exclusion-supplied-by-the-host)                               |
| `teamsPacingShare`      | `number`                               | No       | Share of the tenant's Teams request budget this instance uses, above 0 and at most 1. Default `1`. Set `1 / n` when `n` processes back up teams of one tenant. See [Teams pacing](/teams-backup#pacing) |

Construction is synchronous and makes no network requests. It throws `ConfigError` (`ATLAS_CONFIG_INVALID`) when:

- a required field is missing or blank, or the passphrase is shorter than 14 UTF-8 bytes;
- neither or both of `clientSecret` and `clientCertificate` are given;
- `clientCertificate` is not a PEM certificate with its own RSA private key of at least 2048 bits, or `clientCertificatePassword` does not decrypt that key;
- `s3Endpoint` is not a valid URL as described above, or `s3Bucket` is not a valid S3 bucket name;
- `onStorageRequest` is not a function, or `throttleCoordinator` lacks `wait` and `raise` functions;
- `ownerExclusion` lacks an `acquire` function;
- `teamsPacingShare` is outside the range above 0 and at most 1;
- `s3ConnectionTimeoutMs`, `s3IdleTimeoutMs`, or `s3MaxAttempts` is not an integer in its range.

### Naming

Methods, configuration, options, and result fields are camelCase. Three exceptions:

- Keys of maps that Atlas does not define stay verbatim: `deltaLinks` (keyed by Graph folder ID), `requestsByType` (keyed by request label), and `byService` (keyed by pool name, such as `sharepoint_onedrive`).
- `readMessage().message` keeps the raw Microsoft Graph payload exactly as stored.
- Error properties are snake_case, such as `ThrottledError.retry_after_ms` and `GraphUnavailableError.status_code`. See [Errors](#errors).

## Validation

`atlas.validate()` is optional. Call it after provisioning the tenant bucket to confirm the configuration works before the first run.

```ts
import {
  AuthError,
  GraphUnavailableError,
  StorageError,
  WrongPassphraseError,
} from '@wisecom/atlas-sdk';

try {
  await atlas.validate();
} catch (error) {
  if (error instanceof StorageError) {
    console.error('Check the S3 endpoint, credentials, and tenant bucket access.');
  } else if (error instanceof WrongPassphraseError) {
    console.error("The passphrase does not open this tenant's existing data key.");
  } else if (error instanceof GraphUnavailableError) {
    console.error('Microsoft Entra ID is unavailable. Try again later.');
  } else if (error instanceof AuthError) {
    console.error('Microsoft Entra ID refused the credentials.');
  }
  throw error;
}
```

`validate(): Promise<void>` runs three checks in order and stops at the first failure. The tenant bucket is `s3Bucket` when set, otherwise `atlas-{tenantId}`.

| Check                                               | Failure                                            | What to do                                                                                                                                           |
| --------------------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| S3 `HeadBucket` on the tenant bucket                | `StorageError`, `ATLAS_STORAGE_FAILURE`            | Check the endpoint, region, credentials, and `s3:ListBucket` access. A missing bucket fails: provision it first                                      |
| Unwrap `_meta/dek.enc`, if it exists                | `WrongPassphraseError`, `ATLAS_WRONG_PASSPHRASE`   | Use the passphrase that created this tenant's backups. In a multi-tenant service, confirm each tenant has its own passphrase                         |
| `_meta/dek.enc` exists, if the bucket holds backups | `DataKeyMissingError`, `ATLAS_NOT_FOUND`           | The data key was lost. [Recover it](/troubleshooting#missing-data-key) before the next backup                                                        |
| Microsoft Graph token                               | `AuthError`, `ATLAS_AUTH_DENIED`                   | Microsoft Entra ID refused the credentials. Check the tenant ID, client ID, and client secret or certificate, and that it has not expired                   |
| Microsoft Graph token                               | `GraphUnavailableError`, `ATLAS_GRAPH_UNAVAILABLE` | Microsoft Entra ID did not answer, or answered `408`, `429`, a `5xx`, or `temporarily_unavailable`. The credentials were not judged. Try again later |

- A code names the stage that failed. DNS, TLS, and transport failures also fail a stage. The original failure is kept in `cause`. An S3 endpoint that never answers fails a storage check as `StorageError` with a `StorageUnavailableError` cause.
- The token check is one token request, with no Atlas retry beyond the attempts `@azure/identity` makes itself, so `retries` on a `GraphUnavailableError` from `validate()` is `0`. Only a refusal by Microsoft Entra ID is `AuthError`. A token request with no response, or one Entra answered `408`, `429`, a `5xx`, or `temporarily_unavailable`, is `GraphUnavailableError`, so a host that uses `validate()` as a reachability probe does not mark working credentials as broken during an Entra ID outage. A failure Atlas cannot classify stays `AuthError`.
- When S3 refuses `atlas-{tenantId}` as an invalid bucket name, the first check throws `ConfigError` (`ATLAS_CONFIG_INVALID`) naming the rule. See [Bucket name is not valid](/troubleshooting#bucket-name-is-not-valid).
- The key check makes one storage `GET` and opens the key locally with AES-256-GCM. When there is no key, it also asks for one object under each prefix that holds backups, about 20 small listings, to tell a new tenant from a lost key. It never creates a key, writes an object, or logs key material. A new tenant with no key passes, and the first backup creates the key.
- `validate()` does not check write permission, Object Lock readiness, or workload-specific Microsoft Graph consent. Use [`checkStorage()`](#checkstorage) for Object Lock and conditional writes. See [Security](/security#kek-derivation-scrypt) for passphrase guidance.

## Logging

The SDK is silent by default. Pass a `logger` to receive its output:

```ts
import pino from 'pino';

const log = pino();

const atlas = createAtlasInstance({
  /* ...credentials... */
  logger: {
    debug: (message, fields) => log.debug(fields, message),
    info: (message, fields) => log.info(fields, message),
    warn: (message, fields) => log.warn(fields, message),
    error: (message, fields) => log.error(fields, message),
  },
});
```

`LogSink` has four methods, `debug`, `info`, `warn`, and `error`, so `pino`, `winston`, an OpenTelemetry exporter, or `console` adapts in a few lines.

- Each line carries `fields` that identify its source, in snake_case to match the log schema: `{ "tenant_id": "<tenant-id>", "operation": "backup" }`. `operation` names the SDK method, so one process serving many tenants can attribute output without matching timestamps.
- `debug` lines reach the sink whatever the `DEBUG` environment variable says. Your logger decides which levels to keep.
- Progress is not logged. Use [progress events](#progress-and-cancellation).

::: tip
Logs are not the record of a run. The typed result is: `summary.warnings`, `summary.folderErrors`, `summary.excludedFolders`, `summary.reactionsNotCaptured`, `integrityFailures`, and the other fields documented per method. Do not parse log text to find out what a run did.
:::

## Storage request events

`onStorageRequest` receives one `StorageRequestEvent` per S3 request the instance sends: duration, connection-pool queueing (`socketWaitMs`), backend time (`networkMs`), SDK retries and backoff, payload size, and outcome. Use `durationMs` for end-to-end latency, because `networkMs` excludes queueing and retry backoff. Events never carry object keys, bucket names, or endpoint hosts.

```ts
const atlas = createAtlasInstance({
  /* ...credentials... */
  onStorageRequest: (event) =>
    storageLatency.record(event.durationMs, {
      command: event.command,
      keyClass: event.keyClass,
    }),
});
```

- Without the option nothing is measured and the storage path is unchanged.
- The callback runs synchronously on the storage path, so it should only record. A throw or a rejected promise is ignored.

See [Storage request events](/reference/storage-request-events) for every field and an OpenTelemetry example.

## Instance lifecycle

An instance holds an S3 client with keep-alive socket pools and a cache of bucket state. Create one per tenant and dispose it when finished:

```ts
const atlas = createAtlasInstance({/* ...config... */});
try {
  await atlas.outlook.backup('user@example.com');
} finally {
  await atlas.dispose();
}
```

With `await using`, disposal happens at the end of the block, also when it throws:

```ts
await using atlas = createAtlasInstance({/* ...config... */});
await atlas.outlook.backup('user@example.com');
```

- `dispose()` closes the socket pools, clears the bucket cache, and unbinds the container. It is idempotent and never throws: a failing step is logged and the remaining steps still run. Do not use the instance afterwards.
- A service that creates an instance per request and never disposes it accumulates socket pools for the life of the process.
- Disposal does not wait for operations in flight. Let them finish or cancel them first, or each one leaves its [owner lease](#concurrent-operations) to expire.
- A throttle cooldown still in force when an operation ends keeps a timer running for up to an hour, which holds the Node.js process open. `dispose()` clears it. A script that skips disposal does not exit until the cooldown ends. A `throttleCoordinator` you pass in is yours to clear.
- Outlook reads run one request-window timer per mailbox. `dispose()` stops them. A call still waiting for its mailbox's request window or concurrency slot is rejected and never sent, and so is any Outlook mailbox read an unfinished operation tries afterwards. A cross-tenant restore releases its own timers when it ends.
- Bucket caches are per instance. Two instances with different endpoints and same-named buckets do not share answers about bucket existence or Object Lock support.

::: warning
`dispose()` drops the instance's reference to `encryptionPassphrase` and zeroes derived key buffers. JavaScript strings are immutable, so the passphrase string itself stays in memory until garbage collection reclaims it. If that matters, keep the passphrase in a `Buffer` on your side and treat the process boundary as the security boundary.
:::

## Identifiers

Methods accept the same identifiers as the CLI and normalize them the same way.

| Namespace                                     | Accepts                                                                               | Normalization                                                                                            |
| --------------------------------------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `outlook`, `onedrive`, `contacts`, `calendar` | Email or UPN, or Entra object ID                                                      | An argument containing `@` is looked up through Microsoft Graph. Anything else is used as given          |
| `sharepoint`                                  | Site URL or hostname, or site ID (`siteGuid,webGuid`, with or without a leading host) | An argument without commas is looked up through Graph. A site ID drops its hostname without a Graph call |
| `teams`                                       | Graph team ID (GUID)                                                                  | Trimmed, lowercased, and checked as a GUID. No Graph call                                                |

- A failed lookup throws, so a mistyped address fails instead of addressing an empty scope. Lookups are cached per instance. `resolveUser` and `resolveSite` are available on their own.
- An owner address Microsoft Graph answers `404` for, after 3 reads in about 6 s, resolves to its entry in the identity registry when one exists. A Graph outage that spends the lookup's retry budget throws `GraphUnavailableError` or `ThrottledError` rather than falling back, because the method's next Graph call would spend a second budget on the same outage.
- Methods that only read stored backups (`verify`, `save`, `saveMailbox`, `listSnapshots`, `getSnapshot`, `listSnapshotSummaries`, `listSnapshotItems`, `listFileVersions`, `listPermissions`, `getStats`, `getMailboxStats`) wait at most 15 s for Graph when the identity registry holds the address, then use the registry entry and log a warning. See [Owner lookup](/operations/reliability#owner-lookup).
- Backups record the resolved email and display name in the snapshot, so later listings show readable owners. Object paths always use the object ID.
- A restore target (`targetMailbox`, `targetMailboxId`, `targetOwnerId`) is a live user, so it is looked up through Microsoft Graph alone, as the CLI's `--target` and `--target-owner` are. It never falls back to the identity registry and is never recorded in it, and a `404` rejects with `NotFoundError` naming the target before anything is written.
- Object IDs and site IDs are lowercased before they become part of an object path, so two spellings of one ID address one tree. Graph item IDs (`fileId`, `itemId`) are case-sensitive and never changed. `fileFilter` compares them case-insensitively.
- Outlook data written by v5 used the SMTP address in its paths and is not reachable under object-ID paths. See [Migrating to v6](/migration/v6).

## Contract values

```ts
import {
  isAcceptablePassphrase,
  MIN_PASSPHRASE_BYTES,
  tenantBucketName,
  isValidBucketName,
  canonicalSiteId,
  normalizeOwnerId,
} from '@wisecom/atlas-sdk/contract';

export function onboardingErrors(tenantId: string, passphrase: string): string[] {
  const errors: string[] = [];
  if (!isAcceptablePassphrase(passphrase)) {
    errors.push(`Use at least ${MIN_PASSPHRASE_BYTES} UTF-8 bytes.`);
  }
  if (!isValidBucketName(tenantBucketName(tenantId))) {
    errors.push('This tenant ID cannot name a bucket. Use the tenant GUID in lowercase.');
  }
  return errors;
}

/** The key Atlas reports a site under, as `siteId` in a SharePoint backup result. */
export function siteKey(graphSiteId: string): string {
  return normalizeOwnerId(canonicalSiteId(graphSiteId));
}
```

`@wisecom/atlas-sdk/contract` exports the rules an application has to apply before or outside an SDK call: validating a passphrase in an onboarding form, or keying a SharePoint inventory in a Cloudflare Worker the same way Atlas keys its backups. It imports no Node built-ins and no third-party packages, so it bundles for a browser or a Worker. The main `@wisecom/atlas-sdk` entry exports the same names.

| Export                               | Type                          | Rule                                                                                                                                                                                                                                                                                                        |
| ------------------------------------ | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MIN_PASSPHRASE_BYTES`               | `14`                          | The shortest `encryptionPassphrase` Atlas accepts, in UTF-8 bytes                                                                                                                                                                                                                                           |
| `passphraseByteLength(passphrase)`   | `number`                      | The passphrase's length in UTF-8 bytes. `'ä'` counts as 2                                                                                                                                                                                                                                                   |
| `isAcceptablePassphrase(passphrase)` | `boolean`                     | `true` when `createAtlasInstance`, `rewrapDataKey`, and `keys.rewrapTenantKeys` would accept the passphrase                                                                                                                                                                                                 |
| `tenantBucketName(tenantId)`         | `string`                      | The bucket Atlas uses when `s3Bucket` is not set: `atlas-{tenantId}`, with the tenant ID's case kept                                                                                                                                                                                                        |
| `isValidBucketName(bucket)`          | `boolean`                     | `true` when `createAtlasInstance` would accept the name as `s3Bucket`: 3 to 63 lowercase letters, digits, dots, and dashes, a letter or digit at both ends, and no two adjacent dots                                                                                                                        |
| `canonicalSiteId(siteId)`            | `string`                      | Drops the hostname from Graph's `hostname,siteGuid,webGuid`. An ID already in `siteGuid,webGuid` form is returned unchanged                                                                                                                                                                                 |
| `normalizeOwnerId(ownerId)`          | `string`                      | The form Atlas stores an Entra object ID or a site ID under: lowercased. Compose it with `canonicalSiteId` for a SharePoint site. An email address or UPN is not a key; the SDK resolves it to the object ID through Graph                                                                                  |
| `parseTeamId(teamId)`                | `string \| undefined`         | The form Atlas stores a Teams team ID under: trimmed and lowercased. `undefined` when the result is not a GUID, the same values `teams.backup` refuses with `ConfigError`                                                                                                                                   |
| `isFileStorageContainerSite(webUrl)` | `boolean`                     | `true` when the site's first path segment is `contentstorage` in any case, a [SharePoint Embedded container](/sharepoint-backup#sharepoint-embedded-containers) Atlas cannot back up. `false` for a value that is not a URL. `sharepoint.listSites()` marks the same sites `kind: 'file_storage_container'` |
| `GRAPH_SERVICE_POOLS`                | `readonly GraphServicePool[]` | `outlook`, `sharepoint_onedrive`, `identity`, `teams`: the pool names used in `graphCost.byService` and `GRAPH_SERVICE_LIMITS`                                                                                                                                                                              |

These are the values Atlas enforces with, not copies of them, and they are part of the semver contract. A change to any of them is a major release.

For complete recipes, see [Browser and Worker examples](/reference/contract-examples): tenant onboarding in a browser, a SharePoint and Teams inventory in a Worker, and pool names shared with a scheduler.

`tenantBucketName` does not validate. A tenant ID with uppercase letters, or a domain longer than 57 characters, derives a name S3 refuses, and Atlas reports that only when it creates the bucket or cannot reach it, so a bucket an older Atlas created under such a name stays reachable. Pass the derived name to `isValidBucketName` before provisioning it.

Site IDs are stored without the hostname because the hostname is the part that changes when a tenant renames its SharePoint domain. An inventory that keys sites by Graph's full ID never matches a backup outcome. `canonicalSiteId` keeps the case it is given, and Atlas lowercases the result before using it as a key, so key a site by `normalizeOwnerId(canonicalSiteId(site.id))`. Graph file and item IDs are case-sensitive: never pass them through `normalizeOwnerId`.

## Methods

```ts
// Outlook: mailbox by email or Entra object ID
const result = await atlas.outlook.backup('user@example.com', { forceFull: true });
const mailboxes = await atlas.outlook.listMailboxes();
const snapshots = await atlas.outlook.listSnapshots('user@example.com');
const verification = await atlas.outlook.verify('snapshot-id');
const restore = await atlas.outlook.restore('snapshot-id', { folderName: 'Inbox' });
const save = await atlas.outlook.save('snapshot-id', {
  folderName: 'Inbox',
  outputPath: 'backup.zip',
});
const message = await atlas.outlook.readMessage('snapshot-id', '42');
const status = await atlas.outlook.checkMailboxStatus('user@example.com');

// OneDrive: owner by email or Entra object ID
const od = await atlas.onedrive.backup('user@example.com');
await atlas.onedrive.verify('user@example.com', 'od-snap-123');
await atlas.onedrive.checkStatus('user@example.com');
const odStats = await atlas.onedrive.getStats('user@example.com'); // omit the owner for every drive

// SharePoint: site URL or site ID; returns one result per backed-up site
const site = 'https://contoso.sharepoint.com/sites/Example';
const [sp] = await atlas.sharepoint.backup(site);
const tree = await atlas.sharepoint.backup(site, { includeSubsites: true });
await atlas.sharepoint.verify(site, 'sp-snap-123');
const sites = await atlas.sharepoint.listSites();
const spStats = await atlas.sharepoint.getStats(site); // omit the site for every site

// Calendar and Contacts: mailbox by email or Entra object ID
const calendarStatus = await atlas.calendar.checkStatus('user@example.com');
const contactsStatus = await atlas.contacts.checkStatus('user@example.com');
const calendarStats = await atlas.calendar.getStats('user@example.com');
const contactsStats = await atlas.contacts.getStats('user@example.com');

// Teams: one team per call, by Graph team ID
const teamRun = await atlas.teams.backup(teamId);
const teamStatus = await atlas.teams.status();

// Tenant scope
const check = await atlas.checkStorage({ mode: 'GOVERNANCE', retentionDays: 30 });
const bucket = await atlas.getBucketStats();
const usage = await atlas.getStorageUsage({ breakdown: 'owner' });
```

Method names mirror the CLI: `atlas outlook backup` is `atlas.outlook.backup()`, and `atlas onedrive backup` is `atlas.onedrive.backup()`. The SDK also exposes operations the CLI does not. See [SDK examples](/reference/examples) for production patterns.

Options shared by every long-running method are documented once:

| Topic                    | Applies to                                                                | Section                                                   |
| ------------------------ | ------------------------------------------------------------------------- | --------------------------------------------------------- |
| `onProgress`, `signal`   | `backup`, `restore`, `restoreVersion`, `save`, `verify` of every workload | [Progress and cancellation](#progress-and-cancellation)   |
| `objectLockRequest`      | Every `backup`                                                            | [Object Lock](#object-lock)                               |
| `targetTenant`           | Every `restore`, and Outlook `restoreMailbox`                             | [Cross-tenant restore](#cross-tenant-restore)             |
| `output`                 | Every `save`, and Outlook `saveMailbox`                                   | [Streaming exports](#streaming-exports)                   |
| `quarantine(storageKey)` | Every workload                                                            | [Damaged stored objects](#damaged-stored-objects)         |
| `listSnapshotSummaries`  | Outlook, OneDrive, SharePoint, Contacts, Calendar                         | [Snapshot summaries](#snapshot-summaries)                 |
| `listSnapshotItems`      | Outlook, OneDrive, SharePoint                                             | [Snapshot items](#snapshot-items)                         |
| `findReferencedContent`  | Every workload                                                            | [Finding referenced content](#finding-referenced-content) |

## Outlook

`atlas.outlook` backs up, restores, exports, and inspects mailboxes. Mailbox arguments accept an email address or Entra object ID.

| Method                                      | CLI equivalent             | Description                                                                                                                            |
| ------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `backup(mailboxId, options?)`               | `atlas outlook backup -m`  | Back up one mailbox                                                                                                                    |
| `verify(snapshotId, options?)`              | `atlas outlook verify`     | Verify the restorable state, attachments and the chain of older snapshots included                                                     |
| `restore(snapshotId, options?)`             | `atlas outlook restore -s` | Restore from a snapshot                                                                                                                |
| `restoreMailbox(mailboxId, options?)`       | `atlas outlook restore -m` | Restore all snapshots of a mailbox                                                                                                     |
| `save(snapshotId, options?)`                | `atlas outlook save -s`    | Export a snapshot as a zip of EML files                                                                                                |
| `saveMailbox(mailboxId, options?)`          | `atlas outlook save -m`    | Export all snapshots of a mailbox as a zip of EML files                                                                                |
| `listMailboxes()`                           | `atlas outlook list`       | List backed-up mailboxes                                                                                                               |
| `listSnapshots(mailboxId)`                  | _(none)_                   | List a mailbox's snapshot manifests, entries included. Decrypts every manifest                                                         |
| `listSnapshotSummaries(mailboxId)`          | `atlas outlook list -m`    | List a mailbox's snapshots without entries. See [Snapshot summaries](#snapshot-summaries)                                              |
| `listSnapshotItems(snapshotId, options?)`   | _(none)_                   | Page through every message a snapshot holds. See [Snapshot items](#snapshot-items)                                                     |
| `getSnapshotDetail(snapshotId)`             | `atlas outlook list -s`    | Read one snapshot manifest with its folders and entries, or `undefined`                                                                |
| `readMessage(snapshotId, messageRef)`       | `atlas outlook read`       | Read one stored message, or `undefined`                                                                                                |
| `checkMailboxStatus(mailboxId)`             | `atlas outlook status`     | Count pending changes without moving the sync checkpoint. See [Status results](#status-results)                                        |
| `listAvailableMailboxes(options?)`          | `atlas outlook mailboxes`  | List the tenant's mailboxes through Microsoft Graph                                                                                    |
| `getMailboxStats(mailboxId)`                | `atlas stats -m`           | Mailbox-level statistics                                                                                                               |
| `deleteSnapshot(snapshotId)`                | `atlas outlook delete -s`  | Delete the mailbox's newest snapshot                                                                                                   |
| `deleteMailboxData(mailboxId)`              | `atlas outlook delete -m`  | Delete all data of a mailbox                                                                                                           |
| `pruneSnapshots(mailboxId, options)`        | `atlas outlook prune`      | Remove snapshots older than a cut-off. See [Pruning old snapshots](#pruning-old-snapshots)                                             |
| `findReferencedContent(mailboxId, options)` | _(none)_                   | Report which content objects the stored snapshots reference, reads only. See [Finding referenced content](#finding-referenced-content) |
| `purgeTenantData()`                         | `atlas delete --purge`     | Delete the entire tenant bucket, all workloads                                                                                         |
| `quarantine(storageKey)`                    | `atlas outlook quarantine` | Move an unreadable manifest aside                                                                                                      |

### outlook.backup

Backs up one mailbox. The first run reads every folder; later runs read only what changed since the last sync checkpoint (a Microsoft Graph delta link).

```ts
const result = await atlas.outlook.backup('user@example.com', { excludeJunk: true });

for (const folder of result.summary.excludedFolders) {
  console.log(`${folder.folderPath} not captured: ${folder.reason}`);
}
```

| Option                           | Type                | Description                                                                                                                                                                                                        |
| -------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `forceFull`                      | `boolean`           | Ignore saved sync checkpoints and read every folder in full. Messages that are gone are [recorded as removed](/operations/delta-sync#outlook-full-read-deletions)                                                  |
| `folderFilter`                   | `string[]`          | Back up only these folders, by name, path, or Graph well-known name such as `inbox` or `sentitems`. Leave it out to back up every folder                                                                           |
| `excludeJunk`                    | `boolean`           | Skip Junk Email and its subfolders. Junk is captured by default                                                                                                                                                    |
| `includeRecoverableItems`        | `boolean`           | Also capture the Recoverable Items folders. Off by default. See [Recoverable Items](#recoverable-items)                                                                                                            |
| `pageSize`                       | `number`            | Messages per incremental page requested from Microsoft Graph, a whole number from 1 to 100. Any other value rejects with `ConfigError` before any Graph call. The CLI's `--page-size` clamps instead and passes 10 |
| `ownerEmail`, `ownerDisplayName` | `string`            | Owner labels recorded in the snapshot. Default: the values looked up for an email argument                                                                                                                         |
| `objectLockRequest`              | `ObjectLockRequest` | Retention for the backup data this run writes. See [Object Lock](#object-lock)                                                                                                                                     |
| `objectLockPolicy`               | `ObjectLockPolicy`  | Outlook only. An absolute retention `{ mode, retainUntil }` instead of `objectLockRequest`. See [Object Lock](#object-lock)                                                                                        |
| `hardStopSignal`                 | `AbortSignal`       | Faster stop than `signal`. See [Outlook escalation](#outlook-escalation)                                                                                                                                           |
| `onProgress`, `signal`           |                     | See [Progress and cancellation](#progress-and-cancellation)                                                                                                                                                        |

| Result field                                                       | Description                                                                                                                                       |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `snapshot`                                                         | `id`, `ownerId`, `ownerEmail`, `ownerDisplayName`, `startedAt`, `completedAt`, `objectCount`, `status`                                            |
| `manifest`                                                         | The stored snapshot manifest. See [Snapshot folders](#snapshot-folders) and [Message sender](#message-sender)                                     |
| `mode`                                                             | `'full'`, `'incremental'`, or `'initial'`                                                                                                         |
| `interrupted`, `snapshotStored`                                    | Whether the run was cancelled, and whether `snapshot` was actually stored                                                                         |
| `summary.stored`, `deduplicated`, `attachmentsStored`, `processed` | Message counters                                                                                                                                  |
| `summary.completedFolderCount`, `totalFolderCount`, `elapsedMs`    | Progress of the run                                                                                                                               |
| `retentionExtension`                                               | What the run did to the objects its snapshot reuses. Present with `extendRetention: true`. See [Object Lock](#object-lock)                        |
| `summary.folderErrors`                                             | One line per failed folder or unmatched `folderFilter` selector. A failed folder's line ends with `(Atlas code: <code>)` when the failure has one |
| `summary.folderFailures`                                           | One entry per folder whose sync failed as a whole: `folderId`, `folderPath`, `message`, `code`, and `transient`                                   |
| `summary.warnings`                                                 | One line per notable event, such as a folder whose reactions could not be read                                                                    |
| `summary.excludedFolders`                                          | Folders not captured, with `folderPath` and `reason`                                                                                              |
| `summary.reactionsNotCaptured`                                     | Messages stored without their reactions and pin                                                                                                   |
| `summary.unreadableKeys`                                           | Damaged manifests the run skipped. See [Damaged stored objects](#damaged-stored-objects)                                                          |
| `summary.interrupted`                                              | Same as `interrupted`                                                                                                                             |
| `graphCost`                                                        | Microsoft Graph requests made. See [Graph cost tracking](#graph-cost-tracking)                                                                    |

- **Every folder is covered.** The run walks every mail folder at any depth, including Drafts, Outbox, Junk Email, and folders Exchange hides (`MailFolder.isHidden`).
- **Excluded folders say why.** `reason` is `'junk-excluded'`, `'hidden-system-folder'`, `'recoverable-items-not-mail'`, `'recoverable-items-unrecognised'`, or `'deleted-during-listing'` (Microsoft Graph answered 404 for a folder deleted while the run listed folders). The manifest stores the same list as `excludedFolders`, so a stored snapshot shows whether a folder was captured.
- **Folder selectors.** When some `folderFilter` selectors match, the run backs up the matches and lists each unmatched selector in `summary.folderErrors`. When none match, the call rejects with `NotFoundError`. Well-known names match the same folder whatever the mailbox language. See [`atlas outlook backup`](./cli.md#atlas-outlook-backup).
- **Empty `folderFilter`.** An empty list (`[]`) rejects with `NotFoundError` before any Microsoft Graph call, and nothing is stored. Leave the option out to back up every folder. Releases up to 7.6.1 backed up every folder for `[]`. A blank selector such as `''` matches no folder.
- **Reactions.** A message whose reactions and pin could not be read, because Microsoft Graph returned an error or the read ran out of retries, is still stored and counted in `summary.reactionsNotCaptured`, with one `summary.warnings` line per affected folder. The sync checkpoint still advances, so those properties are read again only when the message changes.
- **Interrupted before any folder.** A run cancelled before it read any folder resolves with `interrupted: true` and `snapshotStored: false`. Its `snapshot` and `manifest` are placeholders that were never stored, `mode` means nothing, and no checkpoint moved. Do not record or look up that snapshot ID. Every other result has `snapshotStored: true`.
- **A run that captured nothing** reports the existing newest snapshot and its count.
- **Failed folders.** `transient` is `true` when the folder failed on a Microsoft Graph call that spent its retry budget (`ATLAS_GRAPH_UNAVAILABLE` or `ATLAS_THROTTLED`), and `false` for any other failure. `code` is `undefined` for an error Atlas did not classify. A failed folder keeps its previous sync checkpoint, so the next backup reads its changes again.
- **Graph outage.** Once a call spends its retry budget and Microsoft Graph does not answer for the mailbox either, the backup rejects with that `GraphUnavailableError` or `ThrottledError` instead of resolving, so the CLI exits `3`. Its `partial_result` holds the result described above for the run up to the outage. When every folder failed, `partial_result.summary.folderFailures` lists each of them with `transient: true` and `completedFolderCount` is `0`. A first backup still stores a snapshot of 0 objects in that case, and `partial_result.snapshot` names it. See [Graph failures](#graph-failures).
- **Counts.** `snapshot.objectCount` counts the messages in the snapshot's chain after recorded removals, the set `verify`, `restore`, and `save` read. `manifest.totalObjects` is a high-water mark: the largest message count any single run of the mailbox stored. It never decreases, and the stale-delta safeguard reads it to tell an unchanged mailbox from one never backed up.

#### Recoverable Items

`includeRecoverableItems` also captures hard-deleted and hold-retained mail from the Exchange dumpster. Incremental backup never reports that mail, so the option is off by default.

```ts
await atlas.outlook.backup('user@example.com', { includeRecoverableItems: true });

const restorable = manifest.entries.filter((entry) => entry.recoverableItems !== true);
await atlas.outlook.restore('snapshot-id', { includeRecoverableItems: true });
```

- `Deletions`, `Purges`, `DiscoveryHolds`, and `SubstrateHolds` are captured. `Versions`, `Calendar Logging`, and `Audits` are listed in `excludedFolders` instead.
- Captured entries carry `recoverableItems: true`. `restore()` and `save()` skip them unless their own `includeRecoverableItems` is set. Restored items go under `Recoverable Items/<subfolder>` in the restore folder, and `save()` uses the same path in the archive.
- The option adds requests only when it is on.

::: warning
Storing purged mail has compliance consequences. See [Recoverable Items and legal hold](/security#recoverable-items-and-legal-hold).
:::

### outlook.verify

Checks that a snapshot can be restored: every message and attachment it and its older snapshots reference is downloaded, decrypted, and checked against its SHA-256.

```ts
const report = await atlas.outlook.verify('snapshot-id', { fast: true });
if (report.failed.length > 0 || report.unverifiable.length > 0) alert(report);
```

| Option                 | Type      | Description                                                                        |
| ---------------------- | --------- | ---------------------------------------------------------------------------------- |
| `fast`                 | `boolean` | Check only that each object exists. Catches deleted objects at almost no bandwidth |
| `onProgress`, `signal` |           | See [Progress and cancellation](#progress-and-cancellation)                        |

| Result field             | Description                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------------------- |
| `snapshotId`             | The snapshot checked                                                                                    |
| `totalChecked`, `passed` | Objects checked, and objects that passed                                                                |
| `failed`                 | Every object that failed, whatever the reason                                                           |
| `failures`               | The objects in `failed` as `{ id, reason }`. See [Failure reasons](#failure-reasons)                    |
| `unverifiable`           | Objects that never had a stored copy. They count against restorability                                  |
| `manifestsInChain`       | Snapshots in the chain this check covered                                                               |
| `chainUnverified`        | `true` when missing older snapshots could not be ruled out. See [Missing snapshots](#missing-snapshots) |
| `interrupted`            | Whether the run was cancelled                                                                           |

#### Failure reasons

| `reason`     | Meaning                                                                                                                                               |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `absent`     | Storage reports that the object does not exist                                                                                                        |
| `damaged`    | The object fails decryption or its checksum                                                                                                           |
| `unreadable` | Storage kept answering an error for this object while it answered other reads. The stored copy may be intact, so verify again once the cause is fixed |

An outage or a lost permission is not a list of failed objects. `verify` rejects with the storage error when the tenant's own metadata cannot be read either, or when 5 objects in a row cannot be read. Every workload's `verify` follows the same rule.

### outlook.restore and restoreMailbox

`restore` writes one snapshot back into a mailbox. `restoreMailbox` restores every snapshot of a mailbox in a date range.

```ts
await atlas.outlook.restore('snapshot-id', { destination: 'Recovered/2026-03 incident' });
```

| Option                    | Type          | Description                                                                                                  |
| ------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------ |
| `folderName`              | `string`      | Restore only this folder and its subfolders, by name or path                                                 |
| `messageRef`              | `string`      | Restore one message by index or ID. `restore` only                                                           |
| `targetMailbox`           | `string`      | Mailbox to restore into. An email address is looked up to its Entra object ID first                          |
| `targetTenant`            | `AtlasTenant` | Restore into another tenant. Requires `targetMailbox`. See [Cross-tenant restore](#cross-tenant-restore)     |
| `destination`             | `string`      | Folder path to restore under, created if missing. Default: a generated `Restore-<timestamp>` folder          |
| `includeRecoverableItems` | `boolean`     | Also restore entries captured from Recoverable Items                                                         |
| `allowIncomplete`         | `boolean`     | Go on without older snapshots that are missing. Default `false`. See [Missing snapshots](#missing-snapshots) |
| `startDate`, `endDate`    | `Date`        | Include snapshots on or after, and on or before, these dates                                                 |
| `onProgress`, `signal`    |               | See [Progress and cancellation](#progress-and-cancellation)                                                  |

Both return a `RestoreResult`:

```ts
interface RestoreResult {
  snapshotId: string;
  restoredCount: number;
  attachmentCount: number;
  errorCount: number;
  attachmentErrorCount: number;
  errors: string[];
  verificationWarnings: string[];
  messages: RestoredMessageReport[];
  restoreFolderName: string;
  outcomeUnknown: OutcomeUnknownMessage[];
  graphCost?: OperationCost; // SDK only
  interrupted: boolean;
  missingSnapshotIds?: string[]; // set by an allowIncomplete run that went on without them
  chainUnverified?: true;
}

interface OutcomeUnknownMessage {
  objectId: string; // source message id from the snapshot
  targetFolderId: string; // Graph id of the folder it was created in, or was being created in
  attachmentName?: string; // set when the message was created and one of its attachments is unknown
  error: string; // the same line as in `errors`
}

interface RestoredMessageReport {
  objectId: string; // source message id from the snapshot
  targetMessageId: string; // Graph id of the message created in the target mailbox
  targetFolderId: string; // Graph id of the folder it was created in
  attachmentsExpected: { file: number; inline: number };
  attachmentsUploaded: { file: number; inline: number };
  attachmentsFailed: number;
}
```

| Field                  | Description                                                                                                                                                                                         |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `errorCount`           | Messages that were not restored. A folder that could not be created counts as every message it held, so in a run that finishes `restoredCount` plus `errorCount` is the number of messages selected |
| `errors`               | One line per failed message or attachment, and one line for a folder that could not be created, which names how many messages it held                                                               |
| `attachmentErrorCount` | Attachment-level failures, as a count. Details are logged during the restore                                                                                                                        |
| `verificationWarnings` | One line per message that received fewer attachments than its snapshot holds                                                                                                                        |
| `messages`             | One report per message created in the target mailbox, in restore order. IDs and counts only, never names or content                                                                                 |
| `restoreFolderName`    | The destination path                                                                                                                                                                                |
| `outcomeUnknown`       | Messages, and attachments of created messages, whose create may have committed although it failed. Each also has its line in `errors`. See the notes below                                          |

- **Destination.** `destination` is relative to the top of the target mailbox and uses `/` between levels, as the drive restores do. Each level, and each source folder beneath it, is reused when it exists, matched case-insensitively. The call rejects before writing any message when the path is empty, `/`, has an empty level, or lies inside a well-known folder such as Inbox. See [atlas outlook restore](/reference/cli#atlas-outlook-restore).
- **No deduplication.** Restoring the same snapshot twice into one destination creates every message twice.
- **Writes that may have committed.** A create is sent once. When it ends with a `500`, `502`, `504`, `408`, `509`, a `503` without `Retry-After`, a timeout, or a dropped connection, Microsoft 365 may have created the item anyway, so the item is listed in `outcomeUnknown` and its `errors` line reads `outcome unknown, the item may exist` (or `the attachment may exist`). Check those items in the target before restoring them again: rerunning the whole restore duplicates every message that landed. An attachment of 3 MiB or more is listed only when about 30 s of reading the restored message did not find it. A message or attachment Graph refused (`400`, `403`, `404`, `409`, `413`) is never listed. A `429` or a `503` with `Retry-After` is retried and never listed. A single-message restore (`messageRef`) whose create ended this way resolves with the message in `outcomeUnknown` instead of rejecting. See [Restore writes are sent once](/troubleshooting#restore-writes-are-sent-once).
- **The chain.** `restore`, `save`, and `verify` read a snapshot together with every older snapshot of the mailbox. `restoreMailbox` and `saveMailbox` read every snapshot in the date range. A message a backup recorded as gone from the folder it was last stored in (in `removed_object_ids`) is left out of every older snapshot in that set. See [Delta sync](/operations/delta-sync#deleted-and-moved-messages-outlook) for which runs record removals.
- **Attachments per message.** `attachmentsExpected` comes from the snapshot: the manifest's attachment list for a Graph JSON entry, or the parts of the stored MIME for a MIME entry. `inline` counts parts embedded in the body (`isInline: true`), `file` counts attachments Outlook lists. A gap between `attachmentsUploaded` and `attachmentsExpected` marks a message that lost attachments. `attachmentsFailed` counts upload errors, which also appear in `errors`. An attachment whose content the backup did not capture is skipped without an error and shows only as that gap. An empty attachment is uploaded with no bytes. See [Attachments without a stored object](/reference/cli#attachments-without-a-stored-object).
- **What the counts prove.** The split shows what Atlas restored, from the same MIME parse that drove the upload, not whether the parse classified every part correctly. `attachmentsUploaded` counts what Atlas sent, not what Microsoft Graph stored. To check what landed, read the created message back and compare:

  ```http
  GET /users/{targetMailbox}/messages/{targetMessageId}/attachments?$select=isInline
  ```

- A message whose creation failed has no report. Its failure is in `errors`.
- **A refusal for the whole mailbox rejects.** An `AuthError` (including `MissingGraphPermissionsError` while the mailbox has accepted no write) or `MailboxNotLicensedError` during the restore rejects the call with that error, and no further folder, message, or attachment is sent. Messages created before it stay in the mailbox; the count is logged, not returned. A message or attachment refused with a missing-permission code after another write was accepted lands in `errors`, and the restore continues. Before 7.2.2 the call resolved with one entry in `errors` for each remaining message.
- **A storage failure rejects.** The call rejects at the first message or attachment storage cannot serve, with `StorageUnavailableError` when storage stopped answering, or with the S3 error when it answered `403` or kept answering `5xx`. That message is not created. Messages created before it stay in the mailbox; the count is logged, not returned. A missing or damaged stored object is still one entry in `errors`. A second call creates every message again, so delete the first restore folder before you retry. The same applies to `restoreMailbox`.

### outlook.save and saveMailbox

Exports a snapshot, or every snapshot of a mailbox, as a zip archive of EML files. A save reads only storage and never writes to Microsoft 365.

```ts
const result = await atlas.outlook.save('snapshot-id', {
  folderName: 'Inbox',
  outputPath: 'inbox.zip',
});
if (result.integrityFailures.length > 0) console.warn(result.integrityFailures);
```

| Option                    | Type       | Description                                                                                                  |
| ------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------ |
| `folderName`              | `string`   | Save only this folder and its subfolders, by name or path                                                    |
| `messageRef`              | `string`   | Save one message by index or ID. `save` only                                                                 |
| `startDate`, `endDate`    | `Date`     | Include snapshots on or after, and on or before, these dates                                                 |
| `outputPath`              | `string`   | Output zip path. Default `Restore-<timestamp>.zip`                                                           |
| `outputMode`              | `number`   | POSIX mode of the archive, such as `0o640`. Default `0o600`, owner only. See [File mode](#file-mode)         |
| `output`                  | `Writable` | Stream the archive here instead of a file. See [Streaming exports](#streaming-exports)                       |
| `skipIntegrityCheck`      | `boolean`  | Skip the SHA-256 check of each object. Default `false`                                                       |
| `includeRecoverableItems` | `boolean`  | Also export entries captured from Recoverable Items                                                          |
| `allowIncomplete`         | `boolean`  | Go on without older snapshots that are missing. Default `false`. See [Missing snapshots](#missing-snapshots) |
| `onProgress`, `signal`    |            | See [Progress and cancellation](#progress-and-cancellation)                                                  |

Both return a `SaveResult`:

```ts
interface SaveResult {
  snapshotId: string;
  savedCount: number;
  attachmentCount: number;
  errorCount: number;
  errors: string[];
  outputPath: string; // empty string when written to a stream
  totalBytes: number;
  integrityFailures: string[];
  graphCost?: OperationCost; // SDK only
  interrupted: boolean;
  missingSnapshotIds?: string[]; // set by an allowIncomplete run that went on without them
  chainUnverified?: true;
}
```

`errors` names messages that are missing from storage or damaged, and `integrityFailures` names damaged attachments and content that does not match its checksum. A storage failure rejects instead and leaves no archive: with `StorageUnavailableError` when storage stopped answering, or with the S3 error when it answered `403` or kept answering `5xx`.

#### messageRef rules

| Call                            | `messageRef`                     | Result                                                                                                                                                                                            |
| ------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `restoreMailbox`, `saveMailbox` | Any value, including `''`        | `ConfigError` (`ATLAS_CONFIG_INVALID`) before the mailbox is looked up, storage is read, or Graph is called. An index counts the messages of one snapshot, and these methods merge every snapshot |
| `restore`, `save`               | Empty or whitespace only         | `ConfigError` before any Graph call, because it would otherwise read as every message                                                                                                             |
| `restore`, `save`               | Names no message in the snapshot | `NotFoundError` (`ATLAS_NOT_FOUND`) before any restore folder or archive is created                                                                                                               |

A `save` or `saveMailbox` that rejects destroys its `output` stream. A `folderName` that matches nothing rejects `restore` and `save` with `NotFoundError`.

### Listings and snapshot detail

```ts
const snapshot = await atlas.outlook.getSnapshotDetail('snapshot-id');

const inbox = snapshot?.folders?.find((folder) => folder.wellKnownName === 'inbox');
const inboxEntries = snapshot?.entries.filter((entry) => entry.folderId === inbox?.folderId);
```

- **`listMailboxes()`** returns one `MailboxSummary` per backed-up mailbox: `ownerId`, `ownerEmail`, `mailboxPurpose`, `snapshotCount`, `totalObjects`, `totalSizeBytes`, `lastBackupAt`. `totalObjects` counts the messages in the latest snapshot's chain, after recorded removals.
- **`listSnapshots(mailboxId)`** decrypts every manifest. Use [`listSnapshotSummaries`](#snapshot-summaries) to list snapshots and [`listSnapshotItems`](#snapshot-items) to read what one holds.
- **`readMessage(snapshotId, messageRef)`** returns `raw` (the stored bytes; RFC 5322 MIME when `payloadFormat` is `'mime'`), `attachments`, and for legacy entries `message`, the parsed Microsoft Graph JSON payload. An attachment with `contentMissing: true`, or with no `storageKey` and a `sizeBytes` above 0, had content the backup did not capture; one with no `storageKey` and `sizeBytes` 0 is empty.

#### Snapshot folders

Outlook manifests carry `folders`, the folders the run selected, so a client can build a folder pane from a snapshot alone.

- Each folder has `folderId`, `displayName`, `folderPath`, `parentFolderId`, and `totalItemCount`, plus `isHidden`, `isRecoverableItems`, and `wellKnownName` when set.
- `wellKnownName` is `inbox`, `drafts`, `sentitems`, `deleteditems`, `junkemail`, `archive`, `outbox`, `conversationhistory`, `searchfolders`, or `recoverableitemsdeletions`. Display names are localized and users can reuse any name, so match on `wellKnownName`, not `displayName`.
- Microsoft Graph v1.0 has no `wellKnownName` property, so each backup looks up each name with one request, charged to the `outlook` pool. A name the mailbox does not have is not tagged. Other lookup failures are reported in `folderErrors`.
- `removedObjectIds` lists the messages the run found gone from a folder. `removedObjectRuns` names the folder of each stretch of that list as `{ count, folderId }`, without a `folderId` when the messages are gone from the whole mailbox. A moved message can be in the list and still be in the snapshot. `verify`, `save`, and `restore` apply the removals for you.
- An incremental manifest lists only the folders its own run selected. Entries carried over from older snapshots can name a folder only an older manifest lists, and manifests from older releases have no `folders`.

#### Message sender

Manifest entries carry `from`, the sender Outlook displays, including delegated and send-as mail. It comes from the incremental page, so it costs no extra request.

```ts
for (const entry of snapshot?.entries ?? []) {
  console.log(entry.from?.address, entry.from?.name); // 'ada@example.com', 'Ada Example'
}
```

`from` is absent on drafts, on system items without a sender, and on entries from older releases. Treat a missing value as an unknown sender. It is personal data, so restrict who can read any listing that includes it.

### Mailbox discovery

`listAvailableMailboxes(options?)` lists the tenant's mailboxes through Microsoft Graph. Pass `{ licensedOnly: true }` to keep only mailboxes with an Exchange Online license.

```ts
const mailboxes = await atlas.outlook.listAvailableMailboxes();
const shared = mailboxes.filter((mb) => mb.mailboxPurpose === 'shared');
const uncovered = mailboxes.filter((mb) => mb.hasInPlaceArchive === true);
const unknown = mailboxes.filter((mb) => mb.hasInPlaceArchive === undefined);
```

Each `TenantMailbox` has `userId`, `mail`, `displayName`, `hasExchangeLicense`, and, when known, `exchangePlanStatus`, `mailboxPurpose`, `purposeLookupError`, `createdAt`, `mailboxSizeBytes`, `itemCount`, and `hasInPlaceArchive`.

#### Shared mailbox identity

`mailboxPurpose` is `'user' | 'linked' | 'shared' | 'room' | 'equipment' | 'others'`, from Graph `mailboxSettings.userPurpose`. `'shared'` marks a shared mailbox. It appears on:

- `TenantMailbox.mailboxPurpose` from `listAvailableMailboxes()`.
- `MailboxSummary.mailboxPurpose` from `listMailboxes()`, taken from the newest manifest that recorded it, so one failed lookup does not blank it.
- `Manifest.mailboxPurpose` from `backup()`, `listSnapshots()`, and `getSnapshotDetail()`, recorded at backup time.

When the lookup fails during discovery, `purposeLookupError` holds the Graph error message. Such a mailbox may still be shared, so do not treat it as an unlicensed user mailbox when deciding what to back up.

#### In-Place Archive coverage

::: warning Archive stores are not backed up
Microsoft Graph cannot read In-Place Archive (Online Archive) mailboxes, so a successful backup of a mailbox with an archive does not cover all its mail. See [In-Place Archive is out of scope](/security#in-place-archive-is-out-of-scope).
:::

`hasInPlaceArchive` is `true`, `false`, or `undefined`. `undefined` means unknown, not "no archive": the value comes from the `Has Archive` column of the mailbox usage report, which needs the optional `Reports.Read.All` permission. Treating `undefined` as covered reports coverage Atlas has not confirmed. No per-mailbox Graph property exposes archive state on v1.0 or beta.

### Deleting Outlook data

| Method                         | Deletes                                                                                                                    |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `deleteSnapshot(snapshotId)`   | The mailbox's newest snapshot and its sync checkpoint                                                                      |
| `deleteMailboxData(mailboxId)` | Everything of the mailbox: content, snapshots, the sync checkpoint, and the deleted snapshots' Atlas 6 replication records |
| `purgeTenantData()`            | The entire tenant bucket, every workload. Takes the [tenant lease](#tenant-lease)                                          |

Each returns `deletedObjects`, `deletedManifests`, `retainedObjects`, `retainedManifests`, `failedObjects`, and `failedManifests`. Retained counts are objects Object Lock kept.

- `deleteSnapshot` accepts only the newest snapshot, because newer snapshots are built on older ones and would lose the messages it recorded. Any other snapshot rejects with `SnapshotNotNewestError` (`ATLAS_SNAPSHOT_NOT_NEWEST`): `err.snapshot_id` names the refused snapshot and `err.newer_snapshot_ids` the ones to delete first. Nothing is deleted.
- While any manifest of the mailbox is unreadable, `deleteSnapshot` rejects with `UnreadableObjectsError` naming the manifest to quarantine.
- Removing the sync checkpoint means the next backup does not resume past the deleted data. See [After a snapshot delete](/operations/delta-sync#after-a-snapshot-delete).

## OneDrive and SharePoint

`atlas.onedrive` works per drive owner (email or Entra object ID) and `atlas.sharepoint` per site (URL or site ID). They expose the same operations.

| Method                                               | CLI equivalent                                     | Description                                                                                                                            |
| ---------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `backup(id, options?)`                               | `atlas onedrive backup`, `atlas sharepoint backup` | Back up every drive of an owner, or every library of a site                                                                            |
| `verify(id, snapshotId, options?)`                   | `verify`                                           | Download, decrypt, and checksum every file of a snapshot                                                                               |
| `restore(id, options)`                               | `restore`                                          | Restore a snapshot. `options.snapshotId` is required                                                                                   |
| `restoreVersion(id, options)`                        | `restore-version`                                  | Push stored file versions back into the live drive or library                                                                          |
| `save(id, options)`                                  | `save`                                             | Export a snapshot as a zip archive. `options.snapshotId` is required                                                                   |
| `listSnapshots(id)`                                  | _(none)_                                           | Snapshot manifests, entries included. Decrypts every manifest                                                                          |
| `listSnapshotSummaries(id)`                          | `list-snapshots`                                   | Snapshots without entries. See [Snapshot summaries](#snapshot-summaries)                                                               |
| `listSnapshotItems(id, snapshotId, options?)`        | _(none)_                                           | Page through every item a snapshot holds. See [Snapshot items](#snapshot-items)                                                        |
| `listFileVersions(id, fileRef)`                      | `list-versions`                                    | Stored versions of one file                                                                                                            |
| `listPermissions(id, snapshotId?)`                   | `list-permissions`                                 | Who had access to which file or folder, and folder colours, at a snapshot. See [Sharing](#sharing)                                     |
| `checkStatus(id)`                                    | `status`                                           | Pending changes per drive or library. See [Status results](#status-results)                                                            |
| `getStats(id?)`                                      | `atlas stats`                                      | Backup statistics. Omit the argument for every drive or site in the tenant                                                             |
| `deleteSnapshot(id, snapshotId)`                     | `delete -s`                                        | Delete the newest snapshot                                                                                                             |
| `deleteOwnerData(ownerId)`, `deleteSiteData(siteId)` | `delete`                                           | Delete everything of a drive owner or site                                                                                             |
| `pruneSnapshots(id, options)`                        | `prune`                                            | Remove snapshots older than a cut-off. See [Pruning old snapshots](#pruning-old-snapshots)                                             |
| `findReferencedContent(id, options)`                 | _(none)_                                           | Report which content objects the stored snapshots reference, reads only. See [Finding referenced content](#finding-referenced-content) |
| `quarantine(storageKey)`                             | `quarantine`                                       | Move an unreadable manifest or version index aside                                                                                     |
| `sharepoint.listSites()`                             | `atlas sharepoint list-sites`                      | Sites the application can read                                                                                                         |
| `sharepoint.resolveSite(urlOrId)`                    | _(none)_                                           | Look up one site                                                                                                                       |

`listSites()` and `resolveSite()` return `siteId`, `siteUrl`, `displayName`, and `kind`: `site`, or `file_storage_container` for a [SharePoint Embedded container](/sharepoint-backup#sharepoint-embedded-containers), which Atlas cannot back up. `listSites()` returns containers rather than leaving them out, so filter on `kind`.

See [OneDrive backup](/onedrive-backup) and [SharePoint backup](/sharepoint-backup) for workload guides.

### Drive backup

```ts
const [sp] = await atlas.sharepoint.backup(site);
if (!sp.snapshot && sp.summary.noSnapshotReason === 'no_content') {
  // Nothing to protect yet. Do not report this site as backed up.
}
```

| Option                           | On         | Description                                                           |
| -------------------------------- | ---------- | --------------------------------------------------------------------- |
| `forceFull`                      | both       | Ignore saved sync checkpoints and read every drive or library in full |
| `folderScope`                    | OneDrive   | Back up one folder of the drive instead of the whole drive            |
| `ownerEmail`, `ownerDisplayName` | OneDrive   | Owner labels recorded in the snapshot                                 |
| `siteUrl`, `siteDisplayName`     | SharePoint | Site labels recorded in the snapshot                                  |
| `includeSubsites`                | SharePoint | Also back up every subsite. The call returns one result per site      |
| `objectLockRequest`              | both       | See [Object Lock](#object-lock)                                       |
| `onProgress`, `signal`           | both       | See [Progress and cancellation](#progress-and-cancellation)           |

OneDrive returns one result; SharePoint returns an array with one result per site.

| Result field                                                               | Description                                                                                                                |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `ownerId` / `siteId`                                                       | The owner or site backed up                                                                                                |
| `snapshot`                                                                 | The snapshot manifest, or `undefined` when none was written                                                                |
| `objectLock`                                                               | The Object Lock policy the run applied, `{ requested, effective }`. Absent without `objectLockRequest`                     |
| `retentionExtension`                                                       | What the run did to the objects its snapshot reuses. Present with `extendRetention: true`. See [Object Lock](#object-lock) |
| `interrupted`                                                              | Whether the run was cancelled                                                                                              |
| `summary.drivesScanned` / `librariesScanned`                               | Drives or libraries read                                                                                                   |
| `summary.filesChanged`, `filesStored`, `filesDeduplicated`, `deletedItems` | File counters                                                                                                              |
| `summary.versionsStored`, `versionsUnavailable`                            | Historical versions stored, and versions Microsoft 365 no longer holds                                                     |
| `summary.snapshotCreated`, `noSnapshotReason`                              | Whether a snapshot was written, and why not                                                                                |
| `summary.cursorUpdated`                                                    | Whether the run saved its sync checkpoint                                                                                  |
| `summary.errors`, `warnings`, `healthy`                                    | Failures, notices, and whether the run is healthy                                                                          |
| `summary.unreadableKeys`                                                   | Damaged manifests the run skipped                                                                                          |

- **`noSnapshotReason`** is set only when a completed run created no snapshot: `'no_changes'` when content exists and nothing changed, `'no_content'` when the drive or site holds nothing to protect. It is absent when a snapshot was created. Interrupted or unhealthy runs report `interrupted` and `errors` instead. The exception is a run whose only problem was [extending retention](#object-lock): it reports the reason and the error.
- **`cursorUpdated`** is `true` when the run saved its sync checkpoint, the position the next run resumes from. A completed run saves it whether or not it created a snapshot, and so does a run that recorded failed files or was cancelled after its scan started; in that case only the drives and libraries it finished advance. It is `false` when the run was cancelled before its scan started, for example with an already-aborted signal or while the drive, library, or subsite list was loading, including a throttle wait on that list. Nothing was read or stored, and the next run resumes from the previous checkpoint.
- **`folderScope` without a match.** When no folder of the owner's drives has the path, the call resolves with a line in `summary.errors` and `healthy: false`, on every run until the path matches. See [One folder instead of the whole drive](/onedrive-backup#folder-scope).
- **A deleted or quarantined snapshot.** A backup whose saved checkpoint names a snapshot that no longer exists reads in full and says why in `summary.warnings`. Until that run, `checkStatus` reports `isUpToDate: false`.
- **`objectLock`** holds the `mode` and `retentionDays` the run requested and the `mode` and `retainUntil` it stamped on each object. It is set whenever the run requested retention, also when it created no snapshot, and `snapshot.objectLock` holds the same when it did. A run cancelled before its scan started reports none. With `includeSubsites: true`, every site's result and snapshot carries it. See [Object Lock](#object-lock).
- **Subsites.** With `includeSubsites: true`, a subsite listing that fails after retries adds its error to the root result's `summary.errors` and sets its `healthy` to `false`. A busy subsite is handled as described in [Concurrent operations](#concurrent-operations).
- **A site tree stopped part-way.** Each site commits its own snapshot before the next starts, so a site tree that full storage or a Graph outage stops has already written the snapshots of the sites before it. The rejection carries them:

  ```ts
  try {
    await atlas.sharepoint.backup(site, { includeSubsites: true });
  } catch (error) {
    if (error instanceof StorageFullError) {
      const done = (error.completed_results ?? []) as SharePointSdkBackupResult[];
      recordSnapshots(done); // the root and every subsite finished before the refusal
      recordFailure(error.failed_owner); // the site whose run met the refusal
      recordPending(error.unattempted_owners); // subsites not started
    }
    throw error;
  }
  ```

  | Rejection                                 | `completed_results`                                                                     | Stopped site                                                   | Not started          |
  | ----------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------- | -------------------- |
  | `StorageFullError`                        | Results of the sites finished before the refusal, in the order `backup()` resolves them | `failed_owner`: the site URL, or the site ID when it has none  | `unattempted_owners` |
  | `GraphUnavailableError`, `ThrottledError` | Results of the sites finished before the outage                                         | `partial_result`: that site's own result, as for a single site | Not listed           |

  `completed_results` is camelCase like a resolved backup, is not enumerable, and is `undefined` when no site finished, such as a refusal or outage on the root site. A single-site run that meets full storage sets only `failed_owner`.

### Drive verify

```ts
const report = await atlas.onedrive.verify('user@example.com', 'od-snap-123');
```

Options: `fast` (existence only), `onProgress`, `signal`. The result has `snapshotId`, `totalChecked`, `passed`, `failedFileIds`, `failures` (the same files as `{ id, reason }`, see [Failure reasons](#failure-reasons)), `indexIssues` (damaged version index objects), `interrupted`, `unreadableKeys`, and `chainUnverified` (see [Missing snapshots](#missing-snapshots)).

### Drive restore

```ts
const snapshotId = 'od-snap-123';
await atlas.onedrive.restore('owner-id', { snapshotId }); // /Restore-2026-08-27T10-15-30/...
await atlas.onedrive.restore('owner-id', { snapshotId, destination: '/DR-drill' });
await atlas.onedrive.restore('owner-id', { snapshotId, inPlace: true });
```

| Option                           | Type                              | Description                                                                                                  |
| -------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `snapshotId`                     | `string`                          | Required. The snapshot to restore                                                                            |
| `fileFilter`                     | `string[]`                        | Restore only these files, by Graph item ID, rooted path, or file name                                        |
| `destination`                    | `string`                          | Folder to restore under. Default: a generated `/Restore-<timestamp>` root                                    |
| `inPlace`                        | `boolean`                         | Write back to the original paths                                                                             |
| `renameTo`                       | `string`                          | New name for the restored file. Only when the restore resolves to exactly one file                           |
| `conflictBehavior`               | `'replace' \| 'rename' \| 'fail'` | What to do when a file exists at the target. Default `'rename'`                                              |
| `restorePermissions`             | `boolean`                         | Reapply captured grants and recreate sharing links. Default `false`. See [Sharing](#sharing)                 |
| `allowIncomplete`                | `boolean`                         | Go on without older snapshots that are missing. Default `false`. See [Missing snapshots](#missing-snapshots) |
| `targetOwnerId` / `targetSiteId` | `string`                          | Restore into another owner or site. Required with `targetTenant`. See [Restore target](#restore-target)      |
| `targetTenant`                   | `AtlasTenant`                     | See [Cross-tenant restore](#cross-tenant-restore)                                                            |
| `onProgress`, `signal`           |                                   | See [Progress and cancellation](#progress-and-cancellation)                                                  |

The result has `snapshotId`, `filesRestored`, `foldersCreated`, `filesSkipped`, `errors`, `outcomeUnknown`, `interrupted`, `unreadableKeys`, `unmatchedFileFilters`, and, as on [Outlook restores](#missing-snapshots), `missingSnapshotIds` and `chainUnverified`.

- `outcomeUnknown` lists each file whose upload may have committed although it failed, as `{ path, error }`: `path` is where the file was being written, and `error` is its line in `errors`. That covers a single-request upload under `'rename'` or `'fail'` and the final chunk of an upload session, when either ended with a `5xx` other than a throttle, a timeout, or a dropped connection. Check those files in the target before restoring them again, because a rerun under `'rename'` next to a file that landed creates a second copy. A refusal such as `400`, `404`, `409`, or `413` is never listed. See [Restore writes are sent once](/troubleshooting#restore-writes-are-sent-once).
- By default nothing existing is overwritten: files go under a new root with `'rename'` on conflict.
- `restore` and `save` require an options object with `snapshotId`. TypeScript enforces it. A JavaScript caller that omits it gets a `TypeError` naming the method. `verify` takes its options optionally.
- When some `fileFilter` values match, the run goes ahead and lists each unmatched value in `unmatchedFileFilters`. When none match, the call rejects with `NotFoundError`.
- `sharepoint.restore` into the source site puts the files of a deleted library into the library that carries its name now, or skips them with an entry in `errors` that names the library. See [Restoring a deleted library](/sharepoint-backup#restoring-a-deleted-library).
- An empty `fileFilter` (`[]`) rejects with `NotFoundError` before anything is written. Leave the option out to restore the whole snapshot. Releases up to 7.6.1 restored every file for `[]`.
- **A refusal for the whole drive or site rejects.** An `AuthError`, or a `403 accessDenied` while the target has accepted no write, rejects the call, and no further file is sent. The `403` arrives as `MissingGraphPermissionsError` whose `permissions` name `Files.ReadWrite.All` (OneDrive) or `Sites.ReadWrite.All` (SharePoint). Files restored before it stay in the target. Any other failure, including a `403 accessDenied` after a folder or file was created, fails only its file and lands in `errors`. Before 7.2.2 the call resolved with one entry in `errors` for each remaining file.
- **A storage failure rejects.** The call rejects at the first file storage cannot serve, with `StorageUnavailableError` when storage stopped answering, or with the S3 error when it answered `403` or kept answering `5xx`. The files restored before it stay in the target, and their count is logged. A missing or damaged stored object is still one entry in `errors`. The same applies to `restoreVersion`.

### Restore target

```ts
await atlas.onedrive.restore('owner-id', { snapshotId, targetOwnerId: 'jane.doe@example.com' });
await atlas.sharepoint.restore('https://contoso.sharepoint.com/sites/Finance', {
  snapshotId: 'sp-snap-123',
  targetSiteId: 'https://contoso.sharepoint.com/sites/Finance-Restore',
});
```

The target takes the same forms as the CLI's `--target-owner` and `--target-site`.

| Option          | Accepts                                                      | Lookup                                       |
| --------------- | ------------------------------------------------------------ | -------------------------------------------- |
| `targetOwnerId` | An email or an Entra object ID                               | An email is resolved, an ID is used as given |
| `targetSiteId`  | A site URL, `hostname:/sites/<name>`, or a composite site ID | Always looked up, because the site is live   |

- The lookup goes through Microsoft Graph alone, in the tenant the restore writes to, which is the destination tenant when `targetTenant` is set. See [Identifiers](#identifiers).
- When the lookup finds no such target, the call rejects with `NotFoundError` naming it, before any file is written. Any other lookup failure, such as a `403` or an outage, rejects with that error.
- The resolved site ID drops its hostname, as the source site's does, so `contoso.sharepoint.com,<siteGuid>,<webGuid>` names the same site as `<siteGuid>,<webGuid>`.

### Sharing

```ts
const result = await atlas.onedrive.restore('owner-id', {
  snapshotId,
  inPlace: true,
  restorePermissions: true,
});
for (const item of result.skippedItems ?? []) {
  console.warn(`${item.path}: ${item.kind} ${item.detail ?? ''}: ${item.reason}`);
}
```

`restorePermissions: true` reapplies each item's captured grants and recreates its sharing links. It is off by default, so a restore into another drive or folder never shares content with the original audience again. See [Restoring sharing](/onedrive-backup#restoring-sharing) and [Restoring permissions re-exposes content](/security#restoring-permissions-re-exposes-content).

| Result field              | Meaning                                                            |
| ------------------------- | ------------------------------------------------------------------ |
| `permissionsApplied`      | Grants and links reapplied                                         |
| `permissionsSkipped`      | Grants and links requested but not reapplied                       |
| `permissionsNotRequested` | Grants and links left out because `restorePermissions` was not set |
| `skippedItems`            | One `{ path, kind, detail, reason }` per permission left out       |

- Each field is present only when non-zero.
- None of these outcomes is added to `errors`, so a grant to a user deleted since the backup does not make the restore partial.

`listPermissions(ownerOrSiteId, snapshotId?)` answers "who had access" from the backup alone, for the newest snapshot when `snapshotId` is absent. It resolves to `{ snapshotId, items, folderColors }`, where each item has `fileId`, `driveId`, `path`, `kind` (`file` or `folder`), and `permissions`, and each entry of `folderColors` has `fileId`, `driveId`, `path`, and `folderColor`.

### Folder colours

| Result field              | Meaning                                                |
| ------------------------- | ------------------------------------------------------ |
| `folderColorsNotRestored` | Restored folders whose captured colour was not applied |

Microsoft Graph refuses every write to a folder's colour, so a restore never attempts one. Like the sharing fields, `folderColorsNotRestored` is present only when non-zero and is never added to `errors`. See [Folder colours](/onedrive-backup#folder-colours).

### restoreVersion

`restoreVersion()` writes stored file versions back into the live drive or library, either one exact version or every file as it was at a point in time.

```ts
// One exact version. List versions first to see what exists.
const versions = await atlas.onedrive.listFileVersions('owner-id', '/Documents/report.docx');
// The SDK does not guarantee an order, so pick the newest stored version explicitly
const previous = [...versions].sort((a, b) =>
  (b.lastModifiedAt ?? '').localeCompare(a.lastModifiedAt ?? ''),
)[0];
if (!previous) throw new Error('No older version is stored for this file');

const result = await atlas.onedrive.restoreVersion('owner-id', {
  fileRef: '/Documents/report.docx',
  versionId: previous.versionId,
});

// Roll one folder back to its state at a point in time
await atlas.sharepoint.restoreVersion('site-id', {
  before: new Date('2026-03-10T00:00:00Z'),
  pathPrefix: '/Shared Documents/Projects',
  placement: 'in-place',
});

if (result.filesSkipped > 0) {
  for (const reason of result.errors) console.warn(reason);
}
```

| Option                 | Description                                                                      |
| ---------------------- | -------------------------------------------------------------------------------- |
| `fileRef`              | Graph item ID, rooted path, or bare file name. Required with `versionId`         |
| `versionId`            | Exact stored version, from `listFileVersions()`                                  |
| `before`               | `Date`. Restores each file's newest version at or before this instant            |
| `pathPrefix`           | Limits a `before` rollback to one folder and its contents, ignoring case         |
| `placement`            | `'copy'` (default) writes a sibling file. `'in-place'` uploads over the original |
| `onProgress`, `signal` | See [Progress and cancellation](#progress-and-cancellation)                      |

Pass either `fileRef` with `versionId`, or `before`. An invalid `Date`, or a `before` that is not a `Date` such as an ISO string, rejects with a `TypeError` before storage is read or Graph is called. The result has `filesRestored`, `filesSkipped`, `errors`, `interrupted`, the `placement` used, and `restored`, an array of `{ fileId, versionId, lastModifiedAt, sizeBytes, restoredTo }`.

- A file with no version at or before the cutoff appears in `errors` and counts as skipped, so a partial rollback is visible.
- `pathPrefix` and a `fileRef` path ignore case, as OneDrive and SharePoint do, so versions recorded under `/docs` and `/Docs` belong to one folder. `/Docs` does not select `/Docs Archive`.
- With `'in-place'`, each path of a drive is written at most once. When several files have had the path, the one that was there at the cutoff is restored, and the others count as skipped with an entry in `errors` that names their file ID. See [When two files have had the same path](/onedrive-backup#when-two-files-have-had-the-same-path).
- Neither placement destroys data. `'copy'` never touches the live file. `'in-place'` uploads a new version, and Microsoft 365 keeps the replaced content in the file's own version history.
- Restored files carry the modification time of the version, not the time of the restore.
- Atlas uploads its own checksum-verified bytes rather than asking Microsoft 365 to restore a version, because Microsoft 365 only restores versions it still holds and those cannot be checked against the snapshot. See [the CLI reference](/reference/cli#atlas-onedrive).
- `sharepoint.restoreVersion` puts the versions of a deleted library into the library that carries its last recorded name, or skips them with one entry in `errors` that names the library. With `'in-place'` they never overwrite a file already at the path, unless `fileRef` is the ID of the deleted library's file. See [Versions of a deleted library](/sharepoint-backup#versions-of-a-deleted-library).

### Drive save

```ts
await atlas.sharepoint.save(site, { snapshotId: 'sp-snap-123', outputPath: 'site.zip' });
```

Options: `snapshotId` (required), `fileFilter`, `outputPath`, `outputMode` (see [File mode](#file-mode)), `output` (see [Streaming exports](#streaming-exports)), `skipIntegrityCheck`, `allowIncomplete`, `onProgress`, `signal`. The result has `snapshotId`, `filesSaved`, `filesSkipped`, `errors`, `integrityFailures`, `outputPath`, `totalBytes`, `interrupted`, `unreadableKeys`, `unmatchedFileFilters`, `missingSnapshotIds`, and `chainUnverified`. `fileFilter` and `allowIncomplete` behave as on restore.

`errors` names files whose stored object is missing or damaged. A storage failure rejects instead and leaves no archive: with `StorageUnavailableError` when storage stopped answering, or with the S3 error when it answered `403` or kept answering `5xx`.

### Drive listings and item metadata

There is no `getSnapshotDetail` for drives. [`listSnapshotItems`](#snapshot-items) pages through everything a snapshot holds. For the changes one run recorded, find its manifest with `listSnapshots`:

```ts
const snapshot = (await atlas.onedrive.listSnapshots('owner-id')).find(
  (manifest) => manifest.snapshotId === 'od-snap-123',
);

for (const entry of snapshot?.entries ?? []) {
  entry.fileSystemInfo?.createdAt; // original client timestamp, reapplied on restore
  entry.createdBy?.displayName; // author, recorded for audit only
  entry.lastModifiedBy?.email;
}
```

- `fileSystemInfo` holds the client-reported timestamps from Microsoft 365. A restore reapplies them. `lastModifiedAt` stays the service-side value, which shows the restore time after a restore.
- Authors and version authors are captured but not reapplied. See [What a drive restore rebuilds, and what it cannot](/security#what-a-drive-restore-rebuilds-and-what-it-cannot).
- These fields are absent on snapshots written before 4.1.0.

Entries can also describe more than files:

| Field         | Meaning                                                                                 |
| ------------- | --------------------------------------------------------------------------------------- |
| `kind`        | `folder`. Absent means a file, which is every entry written before sharing was captured |
| `permissions` | The item's own permissions. Never a link URL                                            |
| `folderColor` | A folder's colour: `colorHex`, `colorTag`, and `emoji`, each present only when set      |

- Each permission has `roles`, and either `link` (`type`, `scope`) or `grantedTo`, with `expiresAt`, `hasPassword`, and `grantedToIdentities`.
- `colorHex` is the palette position the web UI chose, such as `'6'`, not a hex value.
- A folder has an entry only while it has permissions or a colour of its own.
- `changeType: 'permissions_changed'` marks a file whose sharing changed while its content did not. It reuses the stored content of the file's previous entry. On a folder entry it marks a sharing change, and `changeType: 'updated'` marks a change of colour alone.
- `totalFiles` on a manifest counts files only.

### Deleting drive data

| Method                                                                                          | Deletes                                                           |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `onedrive.deleteSnapshot(ownerId, snapshotId)`, `sharepoint.deleteSnapshot(siteId, snapshotId)` | The newest snapshot of the owner or site, and its sync checkpoint |
| `onedrive.deleteOwnerData(ownerId)`, `sharepoint.deleteSiteData(siteId)`                        | Everything of the owner or site                                   |

- `deleteSnapshot` accepts only the newest snapshot, because a drive snapshot stores only its own run's changes and newer snapshots are built on it. Any other rejects with `SnapshotNotNewestError` (`ATLAS_SNAPSHOT_NOT_NEWEST`), naming `err.snapshot_id` and `err.newer_snapshot_ids` to delete first. Nothing is deleted.
- While a manifest of the owner or site is unreadable, the order cannot be checked and the call rejects with `UnreadableObjectsError` naming the manifest to quarantine.
- The check decrypts manifests, so `deleteSnapshot` needs the tenant's data key. `deleteOwnerData` and `deleteSiteData` do not.
- After `deleteSnapshot`, the next `backup` reads every drive or library in full and captures again what the deleted snapshot held. The run's version index is kept, so `listFileVersions` and `restoreVersion` still offer the versions it recorded.

## Pruning old snapshots

```ts
const result = await atlas.outlook.pruneSnapshots('user@example.com', {
  before: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000),
});
if (result.retainedManifestKeys.length > 0 || result.contentSweepSkipped) {
  // Something stayed behind. A later run removes what retention no longer protects.
}

await atlas.onedrive.pruneSnapshots('user@example.com', { before: '2026-08-01', dryRun: true });
await atlas.sharepoint.pruneSnapshots(siteId, { before: cutoff, signal: controller.signal });
await atlas.contacts.pruneSnapshots('user@example.com', { before: '2026-08-01' });
await atlas.teams.pruneSnapshots(teamId, { before: cutoff, dryRun: true });
```

`pruneSnapshots` removes one owner's snapshots older than a cut-off and keeps every newer one restorable and verifiable. Every workload API has it. For Outlook, OneDrive, and SharePoint the oldest kept snapshot becomes a baseline that holds everything the removed snapshots contributed to it, under its own snapshot ID. Contacts, Calendar, and Teams snapshots are each complete, so no baseline is written. Then the older manifests and the content no remaining snapshot references are deleted. See [Snapshot retention](/operations/retention) for the steps, the cost of a run, and what is and is not removed.

| Option   | Type               | Description                                                                                                                                                                                                                                                                                                                                                            |
| -------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `before` | `Date` or `string` | Cut-off, required. A `Date`, an ISO 8601 date or date-time such as `2026-08-01`, or an age such as `90d`, `12w`, or `36h` counted back from now, as the CLI's `--before` takes. A date without a time is midnight UTC, and a date-time without an offset is the host's local time. Snapshots created strictly before it are removed; one created at exactly it is kept |
| `dryRun` | `boolean`          | Report what a run would remove and change nothing. Object Lock is predicted from each snapshot's recorded retention, see [How a dry run predicts Object Lock](/operations/retention#how-a-dry-run-predicts-object-lock)                                                                                                                                                |
| `signal` | `AbortSignal`      | Stops the run between steps and during the content sweep. A repeated call continues where it stopped                                                                                                                                                                                                                                                                   |

| Result field                                                               | Description                                                                                                                           |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `dryRun`, `before`                                                         | Whether this was a dry run, and the cut-off it applied                                                                                |
| `baselineSnapshotIds`                                                      | The oldest kept snapshot, now a baseline. Empty when nothing was older than the cut-off, and always for Contacts, Calendar, and Teams |
| `removedSnapshotIds`                                                       | Snapshots whose manifests were removed, or would be                                                                                   |
| `retainedManifestKeys`                                                     | Manifests older than the cut-off that Object Lock still retains                                                                       |
| `failedManifestKeys`                                                       | Manifests whose deletion failed for another reason                                                                                    |
| `deletedManifests`, `deletedObjects`, `deletedBytes`                       | Object versions deleted, or that a dry run would delete, and their bytes                                                              |
| `retainedManifests`, `retainedObjects`, `failedManifests`, `failedObjects` | Versions Object Lock kept, and versions whose deletion failed                                                                         |
| `contentSweepSkipped`                                                      | Why unreferenced content was not deleted: `unreadable_objects`, `quarantined_objects`, or `interrupted`                               |
| `interrupted`                                                              | `true` when `signal` stopped the run                                                                                                  |

- The newest snapshot is always kept, even when it is older than the cut-off.
- An invalid `before` rejects with a `TypeError` before anything is read, including a date string in another format such as `Dec 1 2026`.
- The call takes the [owner lease](#one-operation-per-owner) and rejects with `OwnerBusyError` (`ATLAS_OWNER_BUSY`) while another operation holds the owner. A dry run takes it too.
- A manifest of the owner that cannot be read rejects with `UnreadableObjectsError` before anything is written.
- Content keys are per owner, so deduplicated content shared by a removed and a kept snapshot stays. The reference scan reads the owner's own manifests and indexes, never the whole tenant.
- An interrupted call leaves every kept snapshot restorable, and repeating it ends in the same state as an uninterrupted call.

## Finding referenced content

```ts
// A replica, opened with a credential that can only list and read
const answer = await atlas.outlook.findReferencedContent(mailboxObjectId, {
  candidates: staleKeys, // content keys of this mailbox, as the bucket listing returned them
  signal: controller.signal,
});
if (answer.status === 'complete') {
  await deleteFromReplica(answer.unreferenced);
} else {
  console.warn(`Deleting nothing: ${answer.reason}`, answer.unreadableKeys);
}
```

`findReferencedContent` reports which of an owner's content objects the snapshots stored in this bucket still reference. It is for a host that prunes a copy of the bucket itself and must know what is safe to delete there. Every workload API has it. It decides from the same references [`pruneSnapshots`](#pruning-old-snapshots) keeps content for, and deletes nothing.

The call only lists and reads objects. It takes no lease, writes nothing, and sends no Microsoft Graph request, so a credential with `s3:ListBucket` and `s3:GetObject` is enough.

| Option       | Type          | Description                                                                                               |
| ------------ | ------------- | --------------------------------------------------------------------------------------------------------- |
| `candidates` | `string[]`    | Storage keys to decide on, required. Every key must be a content key of the owner, see the prefixes below |
| `signal`     | `AbortSignal` | Stops the read before its next storage request. The answer is then `unknown` with reason `interrupted`    |

| Workload   | The owner argument                                        | Content prefixes                                              |
| ---------- | --------------------------------------------------------- | ------------------------------------------------------------- |
| Outlook    | Entra object ID                                           | `data/{mailbox}/`, `attachments/{mailbox}/`                   |
| OneDrive   | Entra object ID                                           | `onedrive/data/{owner}/`                                      |
| SharePoint | Site ID, `siteGuid,webGuid`, with or without its hostname | `sharepoint/data/{site}/`                                     |
| Contacts   | Entra object ID                                           | `contacts/data/{mailbox}/`, `contacts/photos/{mailbox}/`      |
| Calendar   | Entra object ID                                           | `calendar/data/{mailbox}/`, `calendar/attachments/{mailbox}/` |
| Teams      | Graph team ID                                             | `teams/data/{team}/`, `teams/shards/{team}/`                  |

The owner is the ID in the storage keys. An email address or site URL is not looked up, because a lookup asks Microsoft Graph and may write to the identity registry. An Outlook mailbox that Atlas 5 stored under its address is a separate owner: pass that address to ask about it.

### What the answer means

| `status`   | Other fields                          | Meaning                                                                |
| ---------- | ------------------------------------- | ---------------------------------------------------------------------- |
| `complete` | `referenced`, `unreferenced`          | Every candidate is in exactly one of the two lists, in the order given |
| `unknown`  | `reason`, `unreadableKeys` when known | Nothing is known about any candidate. No partial list is given         |

| `reason`              | Cause                                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `unreadable_objects`  | A manifest, version index, channel shard, or read checkpoint is damaged, missing, or written by a newer Atlas            |
| `quarantined_objects` | The owner has quarantined manifests or version indexes, which may reference content nothing else does                    |
| `no_snapshots`        | No snapshot of the owner is stored here. The ID may be mistyped, or the manifests not copied yet                         |
| `changed_during_read` | A manifest, version index, or checkpoint was written or removed during the read. Call again once the writer has finished |
| `interrupted`         | `signal` fired                                                                                                           |

The rule is part of the semver contract:

- **A referenced object is never reported as unreferenced.** Whatever keeps Atlas from knowing every reference gives `unknown`.
- **An unreferenced object may be reported as referenced.** Leftovers of an earlier run, such as a version index whose manifest is gone, still count. Keys are compared by 96-bit digests, so a chance match is possible but negligible. Either way the object is kept, not lost.

Delete only the keys in `unreferenced` of a `complete` answer. Never treat `unknown` as an empty list.

The call rejects when it cannot run at all. A candidate outside the owner's content prefixes, another owner's key included, rejects with a `TypeError`. A refused or failed storage request and a wrong passphrase reject with the errors in [Errors](#errors).

### What it counts as a reference

- Every manifest of the owner in this bucket, a manifest that Object Lock retains included, and the entry parts of a large drive manifest.
- OneDrive and SharePoint: every version index, the per-file indexes of older Atlas versions included.
- Outlook: message blobs and legacy attachment blobs.
- Teams: the shards each snapshot index names, their messages, replies, hosted contents, and kept versions of deleted messages, and what an interrupted channel read has stored so far. A read whose checkpoint head is damaged counts for nothing, because the next backup discards it and starts over.

Only the current version of each object is read. Noncurrent versions of a manifest do not count.

### Keeping the answer true

::: warning Let nothing write to the owner until your deletes are done
The answer describes the bucket at one moment, at the end of the read. A backup stores content before the manifest that names it, and a later snapshot can reuse an object that was unreferenced a moment ago. A copy job can also bring the content before its manifest.
:::

For one owner, run these in order and never side by side: finish the copy, list the candidates, call `findReferencedContent`, delete. If the copy stopped halfway, finish it first. Atlas detects a write during its own read, not one after it.

Delete from a replica only what the primary no longer holds either. A later backup reuses content the primary still has without uploading it again, and provider replication does not send an object twice, so the replica would stay without it. A copy tool that compares both buckets, such as `rclone copy`, restores the object on its next run.

Each call reads every manifest and index of the owner, so pass all candidates of an owner in one call. Manifests are read one at a time, and memory holds the candidates plus roughly 80 bytes per referenced object, about 80 MB for a million files.

## Teams

`atlas.teams` backs up channel messages, one team per call, identified by its Microsoft Graph team ID. Restore is not available. `save` exports a snapshot as a zip archive and makes no Graph calls.

| Method                                                                         | CLI equivalent                                                 | Description                                                                                                                                                                                |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `listTeams()`                                                                  | `atlas teams list-teams`                                       | Teams the application can read, as Microsoft Graph returns them                                                                                                                            |
| `backup(teamId, options?)`                                                     | `atlas teams backup --team <id>`                               | Back up one team's channels                                                                                                                                                                |
| `verify(teamId, snapshotId, options?)`                                         | `atlas teams verify --team <id> -s <snapshot>`                 | Decrypt each channel shard and every blob it references, and compare its SHA-256                                                                                                           |
| `save(teamId, options)`                                                        | `atlas teams save --team <id> -s <snapshot>`                   | Export one snapshot as a zip archive                                                                                                                                                       |
| `listSnapshots(teamId)`                                                        | `atlas teams list-snapshots --team <id>`                       | `{ indexes, unreadableKeys, unsupportedKeys }` for one team. An index's optional `incompleteChannelIds` names failed or partly captured channels. Older indexes have no recorded coverage. |
| `getSnapshot(teamId, snapshotId)`                                              | `atlas teams read --team <id> -s <snapshot>`                   | One snapshot's index with its channels. Reads only that index. See [Reading stored items](#reading-stored-items)                                                                           |
| `status()`                                                                     | `atlas teams status`                                           | Newest snapshot of each team in the tenant                                                                                                                                                 |
| `delete(teamId, snapshotId?)`                                                  | `atlas teams delete --team <id>`                               | Delete all data of a team, or only one snapshot's index                                                                                                                                    |
| `pruneSnapshots(teamId, options)`                                              | `atlas teams prune --team <id>`                                | Remove snapshots older than a cut-off and the shards and messages only they referenced. See [Pruning old snapshots](#pruning-old-snapshots)                                                |
| `findReferencedContent(teamId, options)`                                       | _(none)_                                                       | Report which content objects the stored snapshots reference, reads only. See [Finding referenced content](#finding-referenced-content)                                                     |
| `readChannel(teamId, snapshotId, channelId, options?)`                         | `atlas teams read --team <id> -s <snapshot> --channel <id>`    | One page of a channel's threads. See [Reading stored items](#reading-stored-items)                                                                                                         |
| `readHostedContent(teamId, snapshotId, channelId, messageId, hostedContentId)` | None. `atlas teams save` writes hosted contents to its archive | One captured inline image or file of a stored message                                                                                                                                      |
| `quarantine(storageKey)`                                                       | `atlas teams quarantine --key <key>`                           | Move an unreadable snapshot index aside                                                                                                                                                    |

```ts
const run = await atlas.teams.backup(teamId);
if (!run.summary.healthy) {
  // A channel failed, a failed root is still listed, or the run was interrupted. The other channels still ran.
}
if (run.snapshot) {
  await atlas.teams.verify(teamId, run.snapshot.snapshotId);
}
```

| Backup option          | Description                                                               |
| ---------------------- | ------------------------------------------------------------------------- |
| `channelId`            | Back up only this channel                                                 |
| `concurrency`          | Channels backed up at once, 1 to 16. Default 4                            |
| `forceFull`            | Read every channel in full and write a snapshot even when nothing changed |
| `teamDisplayName`      | Team label recorded in the snapshot                                       |
| `objectLockRequest`    | See [Object Lock](#object-lock)                                           |
| `onProgress`, `signal` | See [Progress and cancellation](#progress-and-cancellation)               |

The instance `tenantId` must be a GUID, not a domain, or `backup` throws `ConfigError`.

| Result field                                                                                                | Description                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `teamId`, `snapshot`, `interrupted`                                                                         | The team, its new snapshot index or `undefined`, and whether the run was cancelled                                                                 |
| `graphCost`                                                                                                 | Microsoft Graph requests, counted in the `teams` pool                                                                                              |
| `objectLock`                                                                                                | The Object Lock policy the run applied, `{ requested, effective }`, also when it wrote no snapshot. Absent without `objectLockRequest`             |
| `retentionExtension`                                                                                        | What the run did to the objects its snapshot reuses. Present with `extendRetention: true`. See [Object Lock](#object-lock)                         |
| `summary.channelsScanned`, `channelsFullRead`                                                               | Channels read, and channels read in full                                                                                                           |
| `summary.threadsChanged`, `messagesStored`, `messagesDeduplicated`, `hostedContentStored`, `threadsDeleted` | Run counters                                                                                                                                       |
| `summary.cursorUpdated`, `snapshotCreated`, `noSnapshotReason`                                              | As on [drive backup](#drive-backup)                                                                                                                |
| `summary.errors`, `warnings`, `healthy`                                                                     | `healthy` reflects channel failures only                                                                                                           |
| `summary.elapsedMs`                                                                                         | Run time                                                                                                                                           |
| `summary.channels`                                                                                          | One entry per channel: `channelId`, `outcome`, `readMode`, `rootsApplied`, `resumedFromCheckpoint`, `elapsedMs`                                    |
| `summary.requests`                                                                                          | `messages` and `default`, each with `requests`, `throttled`, and `achievedRps`                                                                     |
| `summary.unreadableKeys`                                                                                    | Snapshot indexes newer than the run's baseline that could not be read. The run still finishes                                                      |
| `summary.repairedShardKeys`                                                                                 | Unreadable channel shards a `forceFull` run rewrote at the same key. See [Unreadable channel shards](../teams-backup.md#unreadable-channel-shards) |

- `outcome` is `completed`, `incomplete`, `interrupted`, `failed`, or `not_started`. `readMode` is `full` or `delta`.
- Each `processing` progress event of a Teams backup carries `etaMs`, the estimated time left.
- `verify` takes `fast` to check existence only. Its result has `snapshotId`, `totalChecked`, `passed`, `failedStorageKeys`, `unreadableStorageKeys`, `missingStorageKeys`, `unsupportedStorageKeys`, and `interrupted`. `unreadableStorageKeys` names the keys in `failedStorageKeys` that storage did not return, which is the `unreadable` [failure reason](#failure-reasons).
- `save` takes `snapshotId` (required), `channelId` to export one channel, and `outputPath` (with an optional `outputMode`, see [File mode](#file-mode)) or `output`. Its result has `channelsSaved`, `messagesSaved`, `imagesInlined`, `hostedFiles`, `hostedMissing` (hosted contents the backup never captured), `incompleteChannelIds` (channels in the archive that the snapshot marks failed or partly captured), `errors`, `outputPath`, `totalBytes`, and `interrupted`. `errors` names items that are damaged, missing, or written by a newer Atlas. A storage failure rejects instead, with `StorageUnavailableError` when storage never answered, and leaves no archive.
- `status()` returns per team `teamId`, `teamDisplayName`, `lastBackupAt`, `lastSnapshotId`, `totalChannels`, `failedRootCount` and `pendingRecheckCount` (the `Failed roots` and `Pending rechecks` columns of `atlas teams status`), and the damaged-object lists described in [Damaged stored objects](#damaged-stored-objects).

See [Teams backup](../teams-backup.md#backup) for what each counter means and [Pacing](../teams-backup.md#pacing) for running many teams.

## Contacts

`atlas.contacts` backs up, restores, verifies, and deletes one mailbox's personal contacts. Mailbox arguments accept an email address or Entra object ID.

| Method                                             | CLI equivalent                                           | Description                                                                                                                            |
| -------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `backup(mailbox, options?)`                        | `atlas contacts backup -m`                               | Back up changed contacts                                                                                                               |
| `restore(mailbox, options)`                        | `atlas contacts restore -m`                              | Restore a snapshot without overwriting                                                                                                 |
| `verify(mailbox, snapshotId, options?)`            | `atlas contacts verify -m`                               | Verify a snapshot                                                                                                                      |
| `listSnapshots(mailbox)`                           | `atlas contacts list -m`                                 | Snapshots with entries. Decrypts every manifest                                                                                        |
| `listSnapshotSummaries(mailbox)`                   | `atlas contacts list -m`                                 | Snapshots without entries                                                                                                              |
| `getSnapshot(mailbox, snapshotId)`                 | `atlas contacts list -m -s`                              | One snapshot with entries. Reads only its manifest. See [Reading stored items](#reading-stored-items)                                  |
| `deleteMailboxData(mailbox)`                       | `atlas contacts delete -m`                               | Delete all contacts data of a mailbox                                                                                                  |
| `deleteSnapshot(mailbox, snapshotId)`              | `atlas contacts delete -m -s`                            | Delete one snapshot and the mailbox's sync checkpoint                                                                                  |
| `readContact(mailbox, snapshotId, contactId)`      | `atlas contacts read -m -s --contact`                    | One stored contact. See [Reading stored items](#reading-stored-items)                                                                  |
| `readContactPhoto(mailbox, snapshotId, contactId)` | None. `atlas contacts save` writes photos to its archive | The stored photo of one contact                                                                                                        |
| `save(mailbox, options)`                           | `atlas contacts save -m`                                 | Export one snapshot as a zip of vCards. Reads storage only                                                                             |
| `pruneSnapshots(mailbox, options)`                 | `atlas contacts prune -m`                                | Remove snapshots older than a cut-off. See [Pruning old snapshots](#pruning-old-snapshots)                                             |
| `findReferencedContent(mailbox, options)`          | _(none)_                                                 | Report which content objects the stored snapshots reference, reads only. See [Finding referenced content](#finding-referenced-content) |
| `quarantine(storageKey)`                           | `atlas contacts quarantine`                              | Move an unreadable manifest aside                                                                                                      |
| `checkStatus(mailbox)`                             | `atlas contacts status -m`                               | Count pending changes per folder without moving the sync checkpoint. See [Status results](#status-results)                             |
| `getStats(mailbox)`                                | `atlas stats -m --service contacts`                      | Snapshot history and the newest snapshot's totals per folder. Reads storage only                                                       |

```ts
const run = await atlas.contacts.backup('user@example.com');
await atlas.contacts.restore('user@example.com', { snapshotId: run.snapshot!.snapshotId });
```

- `backup` options: `forceFull`, `objectLockRequest`, `onProgress`, `signal`. `forceFull` reads everything again and writes a snapshot even when nothing changed. With `objectLockRequest`, the result and its snapshot carry `objectLock`, and with `extendRetention: true` the result carries `retentionExtension`, as in [Object Lock](#object-lock). The summary has `foldersScanned`, `contactsChanged`, `contactsRemoved`, `objectsStored`, `snapshotCreated`, `noSnapshotReason`, `errors`, `warnings`, `healthy`, and `unreadableKeys`. `warnings` names a folder the listing left out that a direct read still found.
- `restore` options: `snapshotId` (required), `targetMailboxId` to restore into another mailbox, `contactIds`, `targetTenant`, `onProgress`, `signal`. The result has `snapshotId`, `contactsRestored`, `contactsSkipped`, `foldersCreated`, `errors`, `interrupted`, and `unmatchedContactIds`. A contact the target already holds is skipped.
- `contactIds` restores only those contacts, by the `contactId` of the snapshot's entries, and creates only the folders that hold one, with their parents. IDs the snapshot does not hold are returned in `unmatchedContactIds` while the others restore; treat the run as partial. When none matches, or the list is empty, the call rejects with `NotFoundError` before any Graph request. Omit it to restore the whole snapshot. See [Restore selected contacts](/contacts-backup#restore-selected-contacts).
- `restore` rejects when storage fails, at the first contact or photo it cannot read: with `StorageUnavailableError` when storage stopped answering, or with the S3 error when it answered `403` or kept answering `5xx`. That contact is not created, the contacts restored before it stay, and their count is logged. Call `restore` again to continue: it skips what the target holds. A missing or damaged stored object is still one entry in `errors`.
- A target folder whose contacts cannot be listed after retries fails each of its entries with one `errors` line naming the listing failure, and is not listed again in the call. `AuthError` and `MailboxNotLicensedError` reject the call.
- `verify` takes `fast` and returns the same fields as [`outlook.verify`](#outlook-verify).
- `getStats` returns `ownerId`, `snapshotCount`, `firstBackupAt` and `latestBackupAt` (ISO strings, absent when never backed up), `latestSnapshotId`, `totalContacts`, `totalSizeBytes`, `photoCount`, `photoSizeBytes`, `folders` (`folderId`, `folderName`, `contactCount`, `totalSizeBytes`, `photoCount`, `photoSizeBytes`), `monthlyBreakdown` (`month`, `snapshotCount`, `contactCount`, `sizeBytes`), and `aggregationUs`. The totals describe the newest snapshot and each month row the newest snapshot of that month, since every snapshot holds every contact. It reads the summary index and the newest manifest. It rejects with `UnreadableObjectsError` when either a manifest without a summary row or the newest manifest is damaged, and with `NotFoundError` when the newest manifest is removed while it reads. See [Calendar and Contacts statistics](/reference/cli#calendar-and-contacts-statistics).
- `save` options: `snapshotId` (required), `outputPath` (with an optional `outputMode`, see [File mode](#file-mode)) or `output` (a `Writable`, see [Streaming exports](#streaming-exports)), `onProgress`, `signal`. The result has `snapshotId`, `foldersSaved`, `contactsSaved`, `photosSaved`, `errors` (one line per contact or photo left out), `outputPath`, `totalBytes`, and `interrupted`. The call makes no Microsoft Graph request; pass an object ID to skip the mailbox lookup too. See [Contacts backup](/contacts-backup#save) for the archive layout.

See [Contacts backup](/contacts-backup) for the storage layout and restore behaviour.

## Calendar

`atlas.calendar` backs up, restores, verifies, and deletes one mailbox's Outlook calendars, including recurring series and file attachments on events. Mailbox arguments accept an email address or Entra object ID.

| Method                                                            | CLI equivalent                                                | Description                                                                                                                            |
| ----------------------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `backup(mailbox, options?)`                                       | `atlas calendar backup -m`                                    | Back up changed calendars and events                                                                                                   |
| `restore(mailbox, options)`                                       | `atlas calendar restore -m`                                   | Restore a snapshot without overwriting                                                                                                 |
| `verify(mailbox, snapshotId, options?)`                           | `atlas calendar verify -m`                                    | Verify a snapshot                                                                                                                      |
| `listSnapshots(mailbox)`                                          | `atlas calendar list -m`                                      | Snapshots with entries. Decrypts every manifest                                                                                        |
| `listSnapshotSummaries(mailbox)`                                  | `atlas calendar list -m`                                      | Snapshots without entries                                                                                                              |
| `getSnapshot(mailbox, snapshotId)`                                | `atlas calendar list -m -s`                                   | One snapshot with entries. Reads only its manifest. See [Reading stored items](#reading-stored-items)                                  |
| `deleteMailboxData(mailbox)`                                      | `atlas calendar delete -m`                                    | Delete all calendar data of a mailbox                                                                                                  |
| `deleteSnapshot(mailbox, snapshotId)`                             | `atlas calendar delete -m -s`                                 | Delete one snapshot and the mailbox's sync checkpoint                                                                                  |
| `readEvent(mailbox, snapshotId, eventId)`                         | `atlas calendar read -m -s --event`                           | One stored event. See [Reading stored items](#reading-stored-items)                                                                    |
| `readEventAttachment(mailbox, snapshotId, eventId, attachmentId)` | None. `atlas calendar save` writes attachments to its archive | One captured file attachment of a stored event                                                                                         |
| `save(mailbox, options)`                                          | `atlas calendar save -m`                                      | Export one snapshot as a zip of iCalendar files. Reads storage only                                                                    |
| `pruneSnapshots(mailbox, options)`                                | `atlas calendar prune -m`                                     | Remove snapshots older than a cut-off. See [Pruning old snapshots](#pruning-old-snapshots)                                             |
| `findReferencedContent(mailbox, options)`                         | _(none)_                                                      | Report which content objects the stored snapshots reference, reads only. See [Finding referenced content](#finding-referenced-content) |
| `quarantine(storageKey)`                                          | `atlas calendar quarantine`                                   | Move an unreadable manifest aside                                                                                                      |
| `checkStatus(mailbox)`                                            | `atlas calendar status -m`                                    | Count pending changes per calendar without moving the sync checkpoint. See [Status results](#status-results)                           |
| `getStats(mailbox)`                                               | `atlas stats -m --service calendar`                           | Snapshot history and the newest snapshot's totals per calendar. Reads storage only                                                     |

```ts
const run = await atlas.calendar.backup('user@example.com');
if (!run.summary.healthy) console.warn(run.summary.warnings);
```

- `backup` options: `forceFull`, `objectLockRequest`, `onProgress`, `signal`. `forceFull` reads everything again and writes a snapshot even when nothing changed. With `objectLockRequest`, the result and its snapshot carry `objectLock`, and with `extendRetention: true` the result carries `retentionExtension`, as in [Object Lock](#object-lock).
- The backup `summary` has `calendarsScanned`, `calendarsSkipped` (read-only calendars such as Birthdays), `eventsChanged`, `eventsRemoved`, `objectsStored`, `snapshotCreated`, `noSnapshotReason` when no snapshot was written, `warnings` (for example item and reference attachments that are not captured), `attachmentsSkipped` (attachments the stored events carry but the backup does not capture), `errors`, `healthy`, and `unreadableKeys`. `healthy` is `false` when any event failed or `attachmentsSkipped` is above zero.
- Each `listSnapshots` entry has `eventId`, `calendarId`, `eventType` (`singleInstance` or `seriesMaster`), `subject`, `startAt`, `endAt`, `isAllDay`, `recurrence` on series masters, `lastModifiedAt`, `storageKey`, `checksum`, `sizeBytes`, and `attachments`. `startAt` and `endAt` are Graph `dateTime` strings in UTC with no zone designator; an all-day event's are floating midnight dates with an exclusive end. Entries written by 7.4.0 or earlier have only `startAt`. See [Event entries](/calendar-backup#event-entries).
- `restore` options: `snapshotId` (required), `targetMailboxId`, `eventIds`, `targetTenant`, `onProgress`, `signal`. The result has `snapshotId`, `eventsRestored`, `eventsSkipped`, `calendarsCreated`, `errors`, `interrupted`, and `unmatchedEventIds`. An event the target already holds is skipped.
- `getStats` returns `ownerId`, `snapshotCount`, `firstBackupAt` and `latestBackupAt` (ISO strings, absent when never backed up), `latestSnapshotId`, `totalEvents`, `totalSizeBytes`, `attachmentCount`, `attachmentSizeBytes`, `calendars` (`calendarId`, `calendarName`, `eventCount`, `totalSizeBytes`, `attachmentCount`, `attachmentSizeBytes`), `monthlyBreakdown` (`month`, `snapshotCount`, `eventCount`, `sizeBytes`), and `aggregationUs`. The totals describe the newest snapshot and each month row the newest snapshot of that month, since every snapshot holds every event. It reads the summary index and the newest manifest. It rejects with `UnreadableObjectsError` when either a manifest without a summary row or the newest manifest is damaged, and with `NotFoundError` when the newest manifest is removed while it reads. See [Calendar and Contacts statistics](/reference/cli#calendar-and-contacts-statistics).
- `eventIds` restores only those events, by the `eventId` of the snapshot's entries, and creates only the calendars that hold one. A series master's ID brings its exceptions and cancelled occurrences. IDs the snapshot does not hold are returned in `unmatchedEventIds` while the others restore; treat the run as partial. When none matches, or the list is empty, the call rejects with `NotFoundError` before any Graph request. Omit it to restore the whole snapshot. See [Restore selected events](/calendar-backup#restore-selected-events).
- `restore` rejects when storage fails, at the first event or attachment it cannot read: with `StorageUnavailableError` when storage stopped answering, or with the S3 error when it answered `403` or kept answering `5xx`. That event is not created, the events restored before it stay, and their count is logged. Call `restore` again to continue: it skips what the target holds. A missing or damaged stored object is still one entry in `errors`.

```ts
const [snapshot] = await atlas.calendar.listSnapshots('user@example.com');
const meeting = snapshot.entries.find((entry) => entry.subject === 'Quarterly review');
const result = await atlas.calendar.restore('user@example.com', {
  snapshotId: snapshot.snapshotId,
  eventIds: [meeting!.eventId],
});
if (result.unmatchedEventIds?.length) console.warn(result.unmatchedEventIds);
```

- A target calendar whose events cannot be listed after retries fails each of its entries with one `errors` line naming the listing failure, and is not listed again in the call. `AuthError` and `MailboxNotLicensedError` reject the call.
- Restore never sends meeting invitations: restored events carry no attendees, and the attendee list is written into the event body. See [why attendees are not re-invited](/calendar-backup#why-attendees-are-not-re-invited).
- `save` options: `snapshotId` (required), `outputPath` (with an optional `outputMode`, see [File mode](#file-mode)) or `output` (a `Writable`, see [Streaming exports](#streaming-exports)), `onProgress`, `signal`. The result has `snapshotId`, `calendarsSaved`, `eventsSaved`, `attachmentsSaved`, `warnings` (what the `.ics` files could not express; the stored JSON holds it), `errors` (one line per event or attachment left out), `outputPath`, `totalBytes`, and `interrupted`. The call makes no Microsoft Graph request; pass an object ID to skip the mailbox lookup too. See [Calendar backup](/calendar-backup#save) for the archive layout.

See [Calendar backup](/calendar-backup) for the storage layout and restore behaviour.

## Reading stored items

A host that shows users what a backup holds reads single items from a snapshot. From a shell, `atlas calendar list -s`, `atlas contacts list -s`, `atlas calendar read`, `atlas contacts read`, and `atlas teams read` call the same reads; see [CLI commands](/reference/cli#atlas-calendar). Each read takes an ID from `listSnapshots`, `listSnapshotSummaries`, or the Teams snapshot index, reads storage only, takes no owner lease, and writes nothing, so it works with read-only storage credentials. It makes no Microsoft Graph request beyond the mailbox lookup when a Calendar or Contacts call, or the CLI's `-m`, names the mailbox by address. With an object ID, and for every Teams read, it makes none at all, so it works while Microsoft 365 is unavailable.

```ts
const [latest] = await atlas.calendar.listSnapshotSummaries('user@example.com');
const snapshot = await atlas.calendar.getSnapshot('user@example.com', latest.snapshotId);
const entry = snapshot.entries[0];
const { event, attachments } = await atlas.calendar.readEvent(
  'user@example.com',
  snapshot.snapshotId,
  entry.eventId,
);
console.log(event.subject, event.start, event.end, event.attendees);

// Every thread of a channel, 50 at a time
let cursor: string | undefined;
do {
  const page = await atlas.teams.readChannel(teamId, snapshotId, channelId, { cursor });
  for (const thread of page.threads) render(thread.root, thread.replies);
  cursor = page.nextCursor;
} while (cursor !== undefined);
```

| Method                                         | Returns                                                                                                                                                                           |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `calendar.getSnapshot`, `contacts.getSnapshot` | The snapshot's manifest with its entries, the same object `listSnapshots` returns for that ID                                                                                     |
| `contacts.readContact`                         | `snapshotId`, `contactId`, `folderId`, `folderPath`, `displayName`, `hasPhoto`, and `contact`                                                                                     |
| `contacts.readContactPhoto`                    | `snapshotId`, `contactId`, `contentType` (judged from the bytes: JPEG, PNG, or GIF), and `content` as a `Buffer`                                                                  |
| `calendar.readEvent`                           | `snapshotId`, `eventId`, `calendarId`, `calendarName`, `eventType`, `event`, and `attachments` (each `attachmentId`, `name`, `contentType`, `isInline`, `contentId`, `sizeBytes`) |
| `calendar.readEventAttachment`                 | The attachment's fields, `snapshotId`, `eventId`, and `content` as a `Buffer`                                                                                                     |
| `teams.getSnapshot`                            | The snapshot's index with its channels, the same object `listSnapshots` returns in `indexes` for that ID                                                                          |
| `teams.readChannel`                            | `snapshotId`, `channelId`, `threads`, and `nextCursor` while more threads follow                                                                                                  |
| `teams.readHostedContent`                      | `snapshotId`, `channelId`, `messageId`, `hostedContentId`, `contentType`, and `content` as a `Buffer`                                                                             |

- **One snapshot costs one read.** `getSnapshot` reads that snapshot's manifest by its key, one storage GET and one decryption, however many snapshots the mailbox has. `listSnapshots` reads and decrypts every manifest of the mailbox, and each Calendar or Contacts manifest lists the whole mailbox, so listing a summary and reading one snapshot is the cheap way to browse a recovery point. An ID the mailbox has no snapshot for, including a snapshot of another mailbox, rejects with `NotFoundError`. A damaged manifest rejects with `UnreadableObjectsError` naming its key; damage in another snapshot of the mailbox does not affect the call. Teams `getSnapshot` first lists the team's index keys, which returns names only and decrypts nothing, then makes one GET and one decryption for the requested index, where `listSnapshots` decrypts every index of the team. An ID the team has no snapshot for rejects with `NotFoundError` even while another index of the team is damaged.
- **Stored payloads are returned as Graph wrote them.** `contact`, `event`, and each Teams `message` keep Microsoft Graph's own keys; only the fields Atlas adds around them are camelCase. A series master's `event` carries its `exceptionOccurrences` and `cancelledOccurrences`.
- **Teams threads match `save`.** Each thread has `rootId`, `deletedAt`, `root`, and `replies`, oldest reply first. Each message has `id`, `deletedAt`, `keptVersion`, `message`, `hosted` (`id`, `contentType`), and `hostedMissing`, as in the `messages.json` that `save` writes. A deleted message returns its last kept version, or its tombstone when none was kept.
- **Paging.** `readChannel` takes `limit`, 1 to 200 threads (default 50), and `cursor`, the `nextCursor` of the previous page. Threads come in a stable order by root message ID, which for Teams is the post time, so following the cursor returns every thread exactly once. A cursor is opaque and belongs to one snapshot and channel; passing it elsewhere, or a `limit` outside the range, rejects with `ConfigError` before storage is read.
- **Bytes are verified before they are returned.** Photos, attachments, and hosted contents are decrypted whole and checked against their recorded SHA-256 first, so a `Buffer` is never handed out for an object that fails authentication. Objects are bounded by what Microsoft Graph lets a single item hold.

| Situation                                                                                | Error                                                                                                                                                                |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The snapshot, or the ID within it, does not exist                                        | `NotFoundError`. A photo the contact never had and a hosted content the backup never captured count too                                                              |
| The stored item is missing, fails AES-GCM authentication, or does not match its checksum | `UnreadableObjectsError` naming the key in `unreadableKeys`. Other items stay readable                                                                               |
| A damaged message on a `readChannel` page                                                | `UnreadableObjectsError` naming its key, with the rest of the page, including `nextCursor`, in `partialResult`. A damaged root leaves out its thread, as `save` does |
| A damaged Teams channel shard                                                            | `UnreadableObjectsError` naming the shard key                                                                                                                        |
| A damaged Teams snapshot index                                                           | `UnreadableObjectsError` naming the index key, from `getSnapshot`, `readChannel`, and `readHostedContent`                                                            |

The reads hand decrypted personal data to the host. See [Reading stored items](/security#reading-stored-items) in the security model.

## Tenant-wide methods

| Method                          | Description                                                                                                                                                            |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `validate()`                    | Checks storage, the passphrase, and Microsoft Graph access. See [Validation](#validation)                                                                              |
| `checkStorage(request?)`        | Reports what the bucket supports. See [checkStorage](#checkstorage)                                                                                                    |
| `getBucketStats()`              | Logical totals across the tenant: mailboxes, snapshots, messages, and sizes                                                                                            |
| `getStorageUsage(options?)`     | Bytes the bucket physically holds. See [Storage usage](#storage-usage)                                                                                                 |
| `resolveUser(email)`            | Looks up an address's Entra object ID through Microsoft Graph. See [Identifiers](#identifiers)                                                                         |
| `listUsers()`                   | The tenant's identity registry, or `undefined` when none exists yet. Rejects with `DataKeyMissingError` when the [data key is lost](/troubleshooting#missing-data-key) |
| `rewrapDataKey(newPassphrase?)` | Re-wraps the tenant data key. See [Key re-wrap](#key-re-wrap)                                                                                                          |
| `keys`                          | Re-wraps and purges key wrappers across tenants. See [Re-wrapping several tenants](#re-wrapping-several-tenants)                                                       |
| `dispose()`                     | Releases the instance. See [Instance lifecycle](#instance-lifecycle)                                                                                                   |

### checkStorage

```ts
const check = await atlas.checkStorage({ mode: 'GOVERNANCE', retentionDays: 30 });
if (check.conditionalWrites.support !== 'supported') {
  // Schedule one operation per owner yourself. See Concurrent operations.
}
```

The result has `bucket`, `bucketExists`, `reachable`, `versioningEnabled`, `objectLockEnabled`, `modeSupported`, `defaultRetention` (`{ mode, days?, years? }`), the request echoed as `requestedMode` and `requestedRetentionDays`, the `resolvedRetainUntil` it would apply, and `conditionalWrites`. `conditionalWrites` is always present: `{ support: 'supported' | 'ignored' | 'not_probed', detail?: string, violations?: string[] }`, whether the backend refuses a create-only write and a stale compare-and-swap, and accepts a compare-and-swap with the current ETag. `ignored` means at least one rule was broken; `violations` then lists which, as `'create_only'`, `'stale_if_match'`, or `'current_if_match'`, and in the default mode every method that writes throws `ConditionalWritesNotEnforcedError` for this bucket. The probe writes and removes one object under `_meta/storage-check/`, so it needs write access.

`bucketExists` tells a missing bucket from one without versioning or Object Lock. When it is `false`, `versioningEnabled`, `objectLockEnabled`, and `modeSupported` are `false` too, because there was nothing to probe, and `reachable` stays `true`, because the endpoint answered. It is absent when the endpoint does not implement `HeadBucket`.

Every call asks the backend again, so a bucket created or reconfigured since the last call is reported as it is now. Backups on the same instance use the refreshed answer.

`writerExclusion` names what keeps two writers off one owner: `'storage_lease'` by default, or `'host_exclusion'` when the instance has an [`ownerExclusion`](#exclusion-supplied-by-the-host). In `host_exclusion` mode the probe result is reported but does not stop any write. Results from Atlas 7.3.0 and later always carry it; the type marks it optional so a hand-written result keeps compiling.

`lifecycle` reports the readback of the bucket's lifecycle configuration. When `status` is `checked`, `missingActions` lists the missing Atlas actions as `{ ruleId, action, fixedByApply }` entries. `fixedByApply` is `false` for a base rule that is present but disabled or edited, which `applyLifecycle` keeps. When `status` is `not_checked`, `detail` explains why the configuration could not be read.

```ts
const check = await atlas.checkStorage({ applyLifecycle: true });
if (check.lifecycleUpdate?.status === 'failed') {
  console.error(check.lifecycleUpdate.detail);
}
```

`applyLifecycle: true` first adds the Atlas lifecycle rules the bucket lacks and resets broken `atlas-state-versions-*` rules, keeping every other rule, so `lifecycle` reports the result. `lifecycleUpdate` is then `{ status: 'applied', addedRuleIds, replacedRuleIds }`, `{ status: 'unchanged' }`, or `{ status: 'failed', detail }`, and is absent otherwise. A failed update, including a read-back that fails, leaves the previous rules in place. It needs `s3:GetLifecycleConfiguration` and `s3:PutLifecycleConfiguration`. See [Applying the rules to an existing bucket](/self-hosting/storage#applying-the-rules-to-an-existing-bucket).

### Storage usage

`getStorageUsage(options?)` lists the tenant bucket and reports the bytes it physically holds. `getBucketStats()` and the workload `getStats()` methods report logical sizes instead. See [Storage usage](/operations/storage-usage) for categories, request cost, and required permissions.

```ts
const usage = await atlas.getStorageUsage();
console.log(usage.storedBytes, usage.totals.noncurrent.bytes, usage.logicalBytesReferenced);

// Measured in slices of 1,000 list requests
let part = await atlas.getStorageUsage({ maxListRequests: 1000 });
while (!part.complete) {
  part = await atlas.getStorageUsage({
    maxListRequests: 1000,
    continuationToken: part.continuationToken,
  });
}
```

| Option              | Type                    | Description                                                                                            |
| ------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------ |
| `breakdown`         | `'workload' \| 'owner'` | `owner` adds `byOwner`, one row per mailbox, OneDrive owner, or site. Workload rows are always present |
| `maxListRequests`   | `number`                | Stop after this many S3 requests and return a continuation token                                       |
| `continuationToken` | `string`                | Resume a run that stopped early                                                                        |
| `signal`            | `AbortSignal`           | Stop at the next page boundary and return a continuation token instead of throwing                     |

| Field                                         | Description                                                                                                                                                           |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `totals`                                      | `current`, `noncurrent`, `staging`, and `incompleteUploads` as `{ objects, bytes }`, plus `deleteMarkers`                                                             |
| `byWorkload`                                  | The same breakdown per `outlook`, `onedrive`, `sharepoint`, `teams`, `meta`, and `other`. Rows sum to `totals`                                                        |
| `byOwner`                                     | With `breakdown: 'owner'`, rows of `{ workload, ownerId, totals }`, largest first                                                                                     |
| `storedBytes`                                 | Current plus noncurrent plus incomplete upload parts                                                                                                                  |
| `logicalBytesReferenced`                      | Logical bytes the stored backups protect. Set only on a complete run whose manifests could all be read                                                                |
| `logicalBytesByWorkload`                      | The same, per workload, `0` for one without backups. Contacts, Calendar, and Teams count each owner's newest snapshot, see [Storage usage](/operations/storage-usage) |
| `versionsVisible`, `incompleteUploadsVisible` | `false` when the credentials cannot list versions or multipart uploads. Those figures are then incomplete                                                             |
| `complete`, `continuationToken`               | Whether the run finished, and the token that resumes it when it did not                                                                                               |
| `listRequests`                                | S3 requests made so far, across resumed calls                                                                                                                         |
| `startedAt`, `measuredAt`                     | When the first call started, and when this call finished                                                                                                              |

A run that stops early returns rather than throws, so a scheduler can store the token and continue on its next tick. A run that fails on an S3 error throws, and the error carries a token for the last page counted:

```ts
import { getStorageUsageToken } from '@wisecom/atlas-sdk';

let continuationToken: string | undefined;
let usage;
try {
  usage = await atlas.getStorageUsage({ continuationToken, maxListRequests: 1000 });
} catch (err) {
  continuationToken = getStorageUsageToken(err) ?? continuationToken;
  throw err;
}
```

Invalid options, and a token issued for a different tenant, target, or breakdown, throw `ConfigError` before any request. Such an error carries no token.

### Key re-wrap

`rewrapDataKey(newPassphrase?)` re-wraps the tenant's data key under a new passphrase, or under the configured one with current key derivation (KDF) parameters. Use the second form to move a tenant created with weaker scrypt parameters to current ones.

```ts
const result = await atlas.rewrapDataKey(newPassphrase);
console.log(result.passphraseChanged, result.previousKdfId, result.kdfId);
```

| Field               | Type      | Description                                                      |
| ------------------- | --------- | ---------------------------------------------------------------- |
| `tenantId`          | `string`  | Tenant whose key was re-wrapped                                  |
| `passphraseChanged` | `boolean` | `false` when the call re-wrapped under the configured passphrase |
| `previousKdfId`     | `number`  | KDF the wrapper used before the call                             |
| `kdfId`             | `number`  | KDF the new wrapper uses                                         |

::: warning This rotates the wrapper, not the key
The data key does not change, so nothing is re-encrypted and every snapshot stays readable. An attacker who already holds the data key or plaintext is not affected. Use re-wrap after a leaked passphrase, not after a compromised bucket.
:::

- **Old wrappers stay readable.** Buckets are versioned, so the replaced wrapper stays as a noncurrent version. Someone with the old passphrase and permission to read object versions can still unwrap the data key from it. Delete it with `keys.purgeOldWrappers`, or revoke the leaked reader's `s3:GetObjectVersion` permission.
- **Checked before and after.** A wrong current passphrase is rejected before anything is written. After the write the new wrapper is read back and unwrapped, so a resolved call means the tenant opens with the new passphrase.
- **When the check fails,** the previous wrapper is restored and the call throws `DekRewrapVerificationError`. If restoring it also fails, the call throws `DekRewrapRollbackError` and the stored wrapper is in an unknown state. Neither class is exported. Both extend `StorageError`, so branch on `ATLAS_STORAGE_FAILURE` and inspect the bucket before retrying.
- **Missing key.** The call rejects with `DataKeyMissingError` when the bucket holds backups but no key, and with `ConfigError` when it holds no key and no backups. Keep the old passphrase until the key is [recovered](/troubleshooting#missing-data-key).
- **Exclusive.** The call takes the [tenant lease](#tenant-lease), so it rejects with `OwnerBusyError` and changes nothing while any owner of the tenant is busy, and owner operations are refused until it returns.
- **Update your configuration afterwards.** Nothing reads the new passphrase until you do, and an instance still built with the old one fails its next operation.

### Re-wrapping several tenants

`rewrapDataKey` covers this instance's tenant only. When several tenants share one passphrase, a change must cover all of them before any instance is built with the new value, or every tenant left behind fails with `WrongPassphraseError`. `atlas.keys` does this across tenants, using this instance's S3 settings.

```ts
const report = await atlas.keys.rewrapTenantKeys({
  tenantIds: ['<tenant-id-1>', '<tenant-id-2>'],
  newPassphrase,
});

if (!report.complete) {
  // Keep the old passphrase. Rerun later: tenants already re-wrapped are skipped.
}
```

| Method                            | Description                                                                |
| --------------------------------- | -------------------------------------------------------------------------- |
| `keys.rewrapTenantKeys(options?)` | Re-wraps each tenant still under the current passphrase. Safe to repeat    |
| `keys.purgeOldWrappers(options?)` | Deletes noncurrent `_meta/dek.enc` versions that hold the current data key |

| Option                | Applies to         | Default                   | Description                                                                   |
| --------------------- | ------------------ | ------------------------- | ----------------------------------------------------------------------------- |
| `tenantIds`           | both               | this instance's tenant    | Every tenant whose key shares the passphrase. Duplicates count once           |
| `currentPassphrase`   | `rewrapTenantKeys` | the configured passphrase | The passphrase the stored keys open with now                                  |
| `newPassphrase`       | `rewrapTenantKeys` | the configured passphrase | The passphrase to wrap under. Equal to the current one for a KDF-only refresh |
| `previousPassphrases` | `purgeOldWrappers` | `[]`                      | Passphrases an old version may be wrapped under                               |

**`rewrapTenantKeys`** resolves with `outcomes` (one per tenant, in request order), `passphraseChanged`, and `complete`.

| Outcome `status`    | Meaning                                                    |
| ------------------- | ---------------------------------------------------------- |
| `rewrapped`         | Done. Carries `previousKdfId` and `kdfId`                  |
| `already_rewrapped` | Already under the new passphrase                           |
| `no_key`            | The tenant has no data key, and no sign of a lost one      |
| `unopenable`        | The current passphrase does not open the key               |
| `busy`, `failed`    | Not done. Carries `detail`. A missing data key is `failed` |

`complete` is `true` only when every tenant is `rewrapped`, `already_rewrapped`, or `no_key`. Only then may the old passphrase be retired. One tenant failing does not stop the others, and the promise resolves rather than rejects for per-tenant results. It rejects with `ConfigError` before touching any tenant when `newPassphrase` is shorter than 14 UTF-8 bytes. Each tenant runs under its tenant lease.

A bucket that holds backups, or an older version of `_meta/dek.enc`, but no current key has lost it. Its tenant is `failed`, so `complete` is `false`. Keep the old passphrase, because a recovered key opens only with the passphrase it was wrapped under. [Put the key back](/troubleshooting#missing-data-key), then make the same call again. `purgeOldWrappers` reports such a tenant as `versions_left` when versions of the key remain and as `failed` when none do, both with `detail`, and deletes nothing.

**`purgeOldWrappers`** resolves with `outcomes` and `complete`. Each tenant's `status` is `purged`, `versions_left`, `no_key`, `current_unopenable`, `busy`, or `failed`, and lists its noncurrent `versions`, each `deleted`, `retained`, `unverified`, `different_key`, or `failed`.

- The configured passphrase must open a tenant's current wrapper, or nothing of that tenant is deleted.
- Only versions that unwrap to the current data key are deleted. Object Lock governance retention is never bypassed.
- Each tenant runs under its tenant lease, taken as `rewrap`. See [Old wrapper versions](/security#old-wrapper-versions).

The SDK never changes its own configuration. After a complete rotation, build new instances with the new passphrase.

## Snapshot summaries

```ts
const snapshots = await atlas.onedrive.listSnapshotSummaries('user@example.com');
const newest = snapshots[0]; // { snapshotId, createdAt, manifestKey, entryCount, totalFiles, totalSizeBytes, ... }
```

`listSnapshotSummaries` on `atlas.outlook`, `atlas.onedrive`, `atlas.sharepoint`, `atlas.contacts`, and `atlas.calendar` returns an owner's snapshots newest first from its [snapshot summary index](/operations/storage-layout#snapshot-summary-index): one storage listing and one small read, whatever the number of snapshots. `listSnapshots` returns whole manifests and decrypts every one. To read what a snapshot holds, use [`listSnapshotItems`](#snapshot-items).

| Field                              | On                   | Meaning                                                                |
| ---------------------------------- | -------------------- | ---------------------------------------------------------------------- |
| `snapshotId`, `createdAt`          | all                  | Snapshot identity and time                                             |
| `manifestKey`                      | all                  | Object path of the snapshot's manifest                                 |
| `entryCount`                       | all                  | Entries in this snapshot's own manifest, which holds one run's changes |
| `totalSizeBytes`                   | all                  | The manifest's `totalSizeBytes`                                        |
| `ownerId` / `siteId` / `mailboxId` | all                  | The owner                                                              |
| `objectCount`                      | Outlook              | Messages in the snapshot's chain, after recorded removals              |
| `totalObjects`, `removedCount`     | Outlook              | Message high-water mark, and message IDs the run recorded removed      |
| `objectLock`                       | All                  | Effective Object Lock mode and `retainUntil`, when set                 |
| `mailboxPurpose`, `aggregates`     | Outlook              | Mailbox purpose, and per-folder totals when recorded                   |
| `totalFiles`                       | OneDrive, SharePoint | The manifest's `totalFiles`                                            |
| `totalContacts` / `totalEvents`    | Contacts / Calendar  | Items in the snapshot                                                  |
| `ownerEmail`, `ownerDisplayName`   | Outlook, OneDrive    | Owner labels recorded at backup time                                   |
| `siteUrl`, `siteDisplayName`       | SharePoint           | Site labels recorded at backup time                                    |

A summary row stands in for its manifest without decrypting it, so a manifest damaged after its row was written is still listed. A manifest with no row that cannot be decrypted is reported through the partial result described in [Damaged stored objects](#damaged-stored-objects). Run `verify` to check manifests at rest.

## Snapshot items

```ts
for await (const page of atlas.outlook.listSnapshotItems('snapshot-id')) {
  for (const message of page) console.log(message.objectId, message.subject);
}

const pages = atlas.onedrive.listSnapshotItems('user@example.com', 'od-snap-123', {
  pageSize: 200,
});
```

`listSnapshotItems` on `atlas.outlook`, `atlas.onedrive`, and `atlas.sharepoint` yields every message, file, and folder entry a snapshot holds, which is what a restore of it selects from. A manifest records only what one run changed, so Atlas folds the snapshot's manifest with every older one of the same owner: each item appears once, as its newest entry, and deleted items are left out.

| Option     | Default | Meaning                                                                                    |
| ---------- | ------- | ------------------------------------------------------------------------------------------ |
| `pageSize` | 1,000   | Most items in one page. A whole number of at least 1, or the call rejects with `TypeError` |

- **The first page does the work.** Atlas reads the whole chain before it yields, then reads nothing more from storage. Errors therefore arrive with the first page: `NotFoundError` for an unknown snapshot, and `UnreadableObjectsError` when the chain may need a damaged manifest.
- **Pages are released as you go.** Atlas drops its reference to a page once it is yielded, so keep only what you need from it.
- **Recoverable Items are included** for Outlook, marked `recoverableItems: true`. A restore or save leaves them out unless asked.

### Memory

`listSnapshotItems`, every `restore`, and every `save` read a chain one manifest at a time and keep only the newest entry of each item. Peak memory depends on how many items the snapshot holds and on its largest manifest, not on the number of snapshots.

Measured on Node.js 26 through the SDK against MinIO, for a mailbox or drive with one full manifest and 30 daily ones, in a container limited to 2 GiB. The figures are the peak memory of the whole process until the items are selected.

| Items in the snapshot | Outlook  | OneDrive |
| --------------------- | -------- | -------- |
| 100,000               | 520 MB   | 530 MB   |
| 200,000               | 800 MB   | 810 MB   |
| 300,000               | 1,100 MB | 980 MB   |

Plan about **300 MB per 100,000 items** on top of 250 MB for the process. Subjects, sender names, or file names outside Latin-1 add about a quarter. SharePoint uses the same code and entry format as OneDrive.

`listSnapshots` returns every entry of every manifest, so its memory also grows with the number of snapshots: the result alone takes about 85 MB per 100,000 Outlook entries and 145 MB per 100,000 OneDrive entries. For a drive with four full manifests of 100,000 files, `listSnapshots` peaked at 1,220 MB and `listSnapshotItems` at 710 MB.

::: warning A save needs more than its selection
The ZIP writer keeps a record of every file it has written until the archive is closed. A complete save of 100,000 small items peaked at about 1.2 GB in a 2 GiB container and ran out of heap in a 1 GiB one. Export a large mailbox by folder, or give the process more memory. Node.js derives its heap limit from the container's memory. Raise it with `NODE_OPTIONS=--max-old-space-size=<MB>`.
:::

## Status results

`checkMailboxStatus`, `calendar.checkStatus`, `contacts.checkStatus`, `onedrive.checkStatus`, and `sharepoint.checkStatus` ask Microsoft Graph for changes since the last backup without moving the saved sync checkpoint. They write no cursor, snapshot, or lease.

```ts
const status = await atlas.onedrive.checkStatus('user@example.com');
if (!status.isUpToDate) scheduleBackup(status.ownerId, status.totalPendingChanges);
```

Each result has `lastBackupAt`, `lastSnapshotId`, `isUpToDate`, `totalPendingChanges`, and one row per folder (`folders`, Outlook and Contacts), calendar (`calendars`), drive (`drives`), or library (`libraries`) with `hasBackup`, `isUpToDate`, and its pending counts. A row with `hasBackup: false` has no saved sync link: the next backup reads it in full.

| Field                          | On                                                                       | Meaning                                                                                                                                                                                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pendingNew`, `pendingRemoved` | Each Outlook folder, contact folder, or calendar                         | Items the delta reports as added or changed, and as removed, since the last backup. This is what the next backup reads, which can exceed what it stores: an item created and deleted in between counts once                                              |
| `pendingChanges`               | Each drive or library                                                    | Changed files. Counts files only, as backup does, and is exact unless `fullReadPending` is set                                                                                                                                                           |
| `pendingCapped`                | Each folder or calendar, and the Outlook, Calendar, and Contacts results | The check stopped at 5 delta pages (of 50 messages for Outlook), so the pending counts are a lower bound. The row and the result are not up to date, even when the counts are `0`                                                                        |
| `checkpointExpired`            | Each folder, calendar, drive, or library                                 | Graph rejected the saved sync link as expired. The next backup re-reads the row in full, the counts are its current contents, and the row is not up to date                                                                                              |
| `fullReadPending`              | Each drive or library                                                    | The saved sync link cannot be resumed, because it expired or an older Atlas version saved it with fewer fields. The next backup re-reads the row in full, `pendingChanges` counts the files it holds now and no deletions, and the row is not up to date |
| `peekError`                    | Each folder, drive, or library                                           | `<ErrorClass>: <message>` when the check failed for another reason. The row and the result are not up to date                                                                                                                                            |
| `failedItems`                  | Each drive or library                                                    | Files of that drive in the list of failed files                                                                                                                                                                                                          |
| `totalFailedItems`             | OneDrive and SharePoint results                                          | Every failed file. Any makes `isUpToDate` false                                                                                                                                                                                                          |
| `unreadableKeys`               | Every status result                                                      | Damaged snapshot manifests. `lastSnapshotId` is then the newest readable snapshot                                                                                                                                                                        |
| `graphCost`                    | Outlook, Calendar, Contacts                                              | Microsoft Graph requests made                                                                                                                                                                                                                            |

A permission problem is never reported as pending changes:

| Situation                                                                                                | Result                                                                                                 |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Microsoft Graph answers `401`, or a `403` for a missing grant                                            | Rejects with `AuthError` (`ATLAS_AUTH_DENIED`)                                                         |
| A drive or library refused with a `403` not attributed to a missing grant                                | That row's `peekError` names `GraphAccessRefusedError`                                                 |
| A SharePoint site, OneDrive owner, or mailbox refused that way, or a site or OneDrive that answers `423` | Rejects with `GraphAccessRefusedError` (`ATLAS_ACCESS_REFUSED`)                                        |
| An unlicensed mailbox                                                                                    | `checkMailboxStatus` and the Calendar and Contacts `checkStatus` reject with `MailboxNotLicensedError` |

## Progress and cancellation

Every `backup`, `restore`, `save`, and `verify` of Outlook, OneDrive, and SharePoint accepts `onProgress` and `signal`, and so do `restoreVersion`, Outlook `restoreMailbox` and `saveMailbox`, Teams `backup`, `verify`, and `save`, and Calendar and Contacts `backup`, `restore`, and `verify`.

| Option       | Type                                      | Description                                                                                      |
| ------------ | ----------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `onProgress` | `(event: OperationProgressEvent) => void` | Receives discovery, per-item, finalization, and terminal events                                  |
| `signal`     | `AbortSignal`                             | Requests cancellation. The request or transfer in flight ends, and the run stops at a safe point |

```ts
const controller = new AbortController();

const result = await atlas.outlook.backup('user@example.com', {
  signal: controller.signal,
  onProgress(event) {
    console.log(event.phase, event.processed, event.total, event.current);
    if (event.processed >= 1000) controller.abort();
  },
});

if (result.interrupted) {
  console.log('Stopped safely. Rerun to continue from the last saved checkpoint.');
}
```

### Progress events

`OperationProgressEvent` has the same shape for every workload:

```ts
interface OperationProgressEvent {
  operation: 'backup' | 'restore' | 'save' | 'verify';
  workload: 'outlook' | 'onedrive' | 'sharepoint' | 'teams' | 'contacts' | 'calendar';
  phase: 'discovering' | 'processing' | 'finalizing' | 'completed' | 'interrupted';
  processed: number;
  total?: number;
  current?: string;
  rate?: number;
  etaMs?: number; // estimated milliseconds left, omitted until one unit has finished
}
```

The callback runs inline. Keep it fast and hand network or database writes to your own queue.

### Cancelling a run

Cancellation does not throw. The call resolves normally with `interrupted: true`.

| What was running                    | Result                                                                                                                                                                  |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A backup                            | Completed folders, drives, and libraries stay committed. The one in progress keeps its previous sync checkpoint, so the next run reads it again                         |
| A restore                           | Reports what it wrote before the stop. A write already sent finishes and counts if accepted. An item stopped before its write is neither counted nor listed in `errors` |
| A save                              | Partial counts. A file export still finalizes a valid zip of the entries it completed. A [stream export](#streaming-exports) is destroyed instead                       |
| An already-aborted signal           | No `discovering` event. The stream is `finalizing`, then `interrupted`                                                                                                  |
| The first listings, before any item | Resolves with `interrupted: true` and writes no snapshot or checkpoint                                                                                                  |

- **Waits end at once.** In every backup, every restore and version restore, and `outlook.save()`, the signal reaches every Microsoft Graph call of the run. It closes the read in flight, and a token request no other call waits for, and ends any retry backoff or throttle wait, including a `Retry-After` of up to an hour, so the call resolves within moments and leaves no socket holding the host process open. That covers an Outlook call still waiting for its mailbox's cooldown, request window, or concurrency slot, which is then never sent.
- **Accepted requests still complete.** Microsoft Graph has no cancel, so a request it already accepted completes on its side and Atlas drops the answer.
- **Restore writes already sent finish first,** because Microsoft 365 may have committed them: a message, event, contact, calendar, folder, or attachment create, a Calendar event update or delete, a contact photo upload, a OneDrive or SharePoint upload of up to 4 MiB, and the final chunk of a larger upload or of an attachment of 3 MiB or more, which runs to its per-attempt deadline. They are counted if accepted, and one that did not complete cleanly is listed in `errors` as `outcome unknown`, and for Outlook, OneDrive, and SharePoint also in `outcomeUnknown`. A Calendar or Contacts rerun recognises such an item by its source tag. A larger file stopped before its final chunk is not created, and its upload session is deleted. See [Upload sessions](/operations/reliability#upload-sessions) and [Writes that are sent once](/operations/reliability#writes-that-are-sent-once).
- **Outlook messages short of attachments.** A message created before the stop whose attachments were not all uploaded is listed in `errors` once, as `<message-id>: N attachment(s) not uploaded: the run was interrupted`.
- **OneDrive and SharePoint downloads.** The signal aborts the download in flight, skips retry backoff and any `Retry-After` wait, and closes a historical version's stream, for files of every size. The interrupted file is not recorded as failed, so it keeps its retry budget. Listing, download URL lookups, the `/content` fallback, and version listing stop too. The CLI passes Ctrl+C to every backup as this signal.
- **Teams.** `backup` closes the request in flight as soon as the signal fires and resolves with `interrupted: true`. The root that request belonged to is not recorded as a failed attempt. Only the channel loop checks the signal, so a signal fired during the team or channel lookups takes effect when the loop starts.

### Outlook escalation

`atlas.outlook.backup` also accepts `hardStopSignal`, for a shutdown deadline. The CLI does not use it: its second Ctrl+C exits the process with status `130`.

```ts
const graceful = new AbortController();
const immediate = new AbortController();

process.on('SIGTERM', () => {
  graceful.abort();
  setTimeout(() => immediate.abort(), 30_000); // shutdown deadline
});

const result = await atlas.outlook.backup('user@example.com', {
  signal: graceful.signal,
  hardStopSignal: immediate.signal,
});
```

| Signal           | Effect                                                                                                                                      |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `signal`         | Ends the Graph request in flight, stops at the next message, and saves the checkpoint of every completed folder. The next run resumes there |
| `hardStopSignal` | Drops the page in flight and its pending attachments. That folder keeps its previous checkpoint and is read again on the next run           |

Both return `interrupted: true` and keep the snapshot written so far. `hardStopSignal` trades re-reading one folder for a faster exit; use it when the deadline matters more than the lost work. OneDrive and SharePoint need no escalation signal.

## File mode

A `save` to `outputPath` creates the archive with mode `0600`, so only the account that runs Atlas can read it. Pass `outputMode` to share it:

```ts
await atlas.contacts.save('user@example.com', {
  snapshotId,
  outputPath: '/srv/exports/contacts.zip',
  outputMode: 0o640, // owner writes, group reads
});
```

The umask does not change `outputMode`. A value outside `0` to `0o777` is rejected with `ConfigError`, which catches decimal `640`. An archive that replaces an existing file does not keep that file's mode. `outputMode` has no effect on Windows, where the directory's access control list decides. See [Exports leave the encryption boundary](/security#exports-leave-the-encryption-boundary).

## Streaming exports

Every `save`, and Outlook `saveMailbox`, accepts an `output` stream instead of `outputPath`. The archive goes straight to its consumer and is never staged on local disk. Use it on read-only or ephemeral filesystems, and for exports large enough that writing them twice costs real time.

```ts
import express from 'express';
import { createAtlasInstance } from '@wisecom/atlas-sdk';

const app = express();
const atlas = createAtlasInstance({/* ...credentials... */});

app.get('/export/:snapshotId', async (req, res) => {
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="export.zip"');

  try {
    const result = await atlas.outlook.save(req.params.snapshotId, { output: res });
    log.info({ saved: result.savedCount, failures: result.integrityFailures }, 'export served');
  } catch (err) {
    // The response is already destroyed, so the client sees a failed transfer.
    log.error({ err }, 'export failed');
  }
});
```

The drive, Contacts, and Calendar workloads take the same option:

```ts
await atlas.contacts.save('user@example.com', { snapshotId, output: res });
await atlas.calendar.save('user@example.com', { snapshotId, output: res });
await atlas.onedrive.save('user@example.com', { snapshotId, output: res });
await atlas.sharepoint.save('https://contoso.sharepoint.com/sites/Engineering', {
  snapshotId,
  output: res,
});
```

Any Node.js `Writable` works: an HTTP response, an upload stream, or a compressor.

| Situation                           | What happens                                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `outputPath` in the result          | Empty string. There is no file                                                                         |
| Counts, errors, `integrityFailures` | Reported as for a file export                                                                          |
| Failed run                          | The stream is destroyed, not ended, including failures during setup before any bytes are written       |
| Interrupted run                     | The stream is destroyed without finalizing the archive. The result reports `interrupted: true`         |
| `output` together with `outputPath` | Rejected with `ConfigError`. Atlas writes one archive, and dropping either value would lose the export |
| `output` together with `outputMode` | Rejected with `ConfigError`. A stream has no file mode                                                 |
| The consumer disconnects            | See [When the consumer disconnects](#when-the-consumer-disconnects)                                    |

A destroyed stream is deliberate: ending it would hand the consumer a short archive that opens like a complete one. Over HTTP the client sees the transfer break, so treat a body without a completed request as a failed export. Headers are already sent, so the status code cannot report the failure. Check the result, or its absence, on the server.

Memory stays bounded to one message or file: each entry is fetched, decrypted, compressed, and flushed before the next starts, and a slow consumer applies backpressure. Drive files over 4 MiB are not held at all. They are verified in a first pass and then decrypted straight into the entry. If such an object changes between the two reads, the export rejects with `ArchiveEntryAbortedError` and the stream is destroyed. See [Nothing is released before it authenticates](/security#nothing-is-released-before-it-authenticates).

### When the consumer disconnects

- The promise rejects with the destination's failure. It does not wait for a `finish` event that will not come.
- No further entries are downloaded. The run stops at the entry it could not write.
- The archive is not finalized, so the bytes already received are not a valid zip.

Handle the rejection on the server even though nobody may be listening on the client side. It is the only record that the export ended early.

## Object Lock

Pass `objectLockRequest` to any backup to apply WORM (write once, read many) retention to the backup data the call writes. The SDK and CLI produce the same policy for the same settings.

```ts
await atlas.outlook.backup('user@example.com', {
  objectLockRequest: { mode: 'COMPLIANCE', retentionDays: 30 },
});

await atlas.onedrive.backup('owner-id', {
  objectLockRequest: { mode: 'GOVERNANCE', retentionDays: 30 },
});
```

| Field             | Behavior                                                                                                                                                               |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mode`            | `GOVERNANCE` (privileged users can shorten retention) or `COMPLIANCE` (nobody can, including root). Default `GOVERNANCE`                                               |
| `retentionDays`   | Converted to an absolute `retainUntil` timestamp in UTC when the run starts                                                                                            |
| `extendRetention` | `true` also extends the retention of the stored objects the snapshot reuses. Requires `retentionDays`; without it the call rejects with `ConfigError`. Default `false` |

Outlook `backup` also takes `objectLockPolicy: { mode, retainUntil }`, where `retainUntil` is an ISO 8601 timestamp. It sets the retain-until date directly, so several runs can lock to one shared expiry. When both are given, `objectLockPolicy` is applied and `objectLockRequest` is only recorded. With `extendRetention: true` the date comes from `objectLockRequest` instead, and `objectLockPolicy` is ignored. OneDrive, SharePoint, Contacts, Calendar, and Teams do not accept it.

- The policy is stamped on each backup object the call writes and applies to that call only. It is not a bucket setting: the bucket's default retention is never set or changed, so the request does not affect other calls, other owners, or other workloads, and concurrent calls with different policies each lock exactly what they wrote.
- Run state is written without the lock, because every run replaces it: delta cursors, Teams read checkpoints, snapshot summary indexes, Outlook `latest.json` and snapshot pointers, owner leases, and the staging uploads of large drive files. See [What Object Lock covers](/operations/immutability#what-object-lock-covers).
- Every workload records the policy as `objectLock: { requested, effective }` on each snapshot manifest or Teams snapshot index, and every workload except Teams, which has no summary index, repeats the effective half as `objectLock` on each [snapshot summary](#snapshot-summaries). The backup result carries it as `manifest.objectLock` for Outlook, and as `objectLock` for the other workloads, set whenever the run requested retention, also when it wrote no snapshot. A snapshot without the field was written without retention, or by a release that did not record it: OneDrive and SharePoint before 7.3.0, Contacts, Calendar, and Teams with 7.3.0 or earlier. The record is for display and audit. The storage backend enforces the lock.
- With `extendRetention: true`, everything the newest snapshot restores is locked until the date the run records. That date is `retentionDays` rounded up to the next 30-day step, or to a multiple of `retentionDays` when that is shorter, so that most runs find it set already. No lock is shortened and no mode is changed. The result then carries `retentionExtension`:

  | Field               | Description                                                                                                                                                               |
  | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `extended`          | Objects whose retention the run extended                                                                                                                                  |
  | `alreadySufficient` | Objects it looked at that were locked long enough                                                                                                                         |
  | `failed`            | Objects not known to be locked long enough. Above zero, the run also has a line in `summary.errors` and `healthy: false`, or for Outlook a line in `summary.folderErrors` |
  | `checkedAllContent` | `false` when an earlier run had already locked the content, so only manifests, indexes and new content were looked at and counted                                         |

  A run cancelled before it could extend everything, or one whose stored objects could not be read, reports an error the same way. The snapshot itself is saved by then. See [Extending the retention of reused content](/operations/immutability#extending-the-retention-of-reused-content) for the cost and what is not extended.

- If a policy is requested and the bucket has versioning or Object Lock disabled, or does not support the mode, the write throws (`ObjectLockVersioningDisabledError`, `ObjectLockUnsupportedError`, `ObjectLockModeRejectedError`) instead of storing unprotected data.

::: danger
Retention under `COMPLIANCE` cannot be shortened or removed by anyone until it expires. See [Immutability and Object Lock](/operations/immutability) before choosing a mode.
:::

## Cross-tenant restore

`createTenant` returns an `AtlasTenant` handle for a second Microsoft 365 tenant. Pass it as `targetTenant` to a restore to write the backup into that tenant.

```ts
import { createAtlasInstance, createTenant } from '@wisecom/atlas-sdk';

const atlas = createAtlasInstance({/* source tenant config */});

const destination = createTenant({
  tenantId: 'contoso.onmicrosoft.com',
  clientId: '<client-id>',
  clientSecret: '<client-secret>',
});
// AuthError when Microsoft Entra ID refuses the credentials,
// GraphUnavailableError when Entra ID is unavailable or unreachable.
await destination.validate();

await atlas.outlook.restore('snapshot-id', {
  targetMailbox: 'user@example.com',
  targetTenant: destination,
});
```

| Method                   | Required target option |
| ------------------------ | ---------------------- |
| `outlook.restore`        | `targetMailbox`        |
| `outlook.restoreMailbox` | `targetMailbox`        |
| `contacts.restore`       | `targetMailboxId`      |
| `calendar.restore`       | `targetMailboxId`      |
| `onedrive.restore`       | `targetOwnerId`        |
| `sharepoint.restore`     | `targetSiteId`         |

- **Who does what.** The instance reads and decrypts the backup with its own S3 credentials and passphrase. The handle's credentials perform every Microsoft Graph write. A target given as an email is looked up in the destination tenant through Graph alone.
- **Explicit target required.** Object IDs differ between tenants, so a restore with `targetTenant` and no target fails with a `TypeError` before any Graph or storage call. A `targetTenant` that `createTenant` did not return fails with `ConfigError`.
- **Outlook needs only the target mailbox.** An Outlook restore names folders from what the snapshots recorded, so it sends Graph requests only for the target mailbox. The same holds for `outlook.save` and `outlook.saveMailbox` of a user Microsoft 365 no longer serves. Snapshots written before Atlas 5.2.3 record no folders, and restoring one needs the source mailbox, which the destination tenant cannot see, so the restore rejects with `NotFoundError` before writing a message.
- **Handle checks.** `createTenant` checks formats without network I/O: `tenantId` is a GUID or an `*.onmicrosoft.com` domain, `clientId` a GUID, `clientSecret` a single token. It takes `clientCertificate` and `clientCertificatePassword` in place of the secret, as `createAtlasInstance` does. The credential is kept in a private field, so `JSON.stringify` and `console.log` of the handle never print it.
- **Permissions.** The destination app needs write permission for the workload being restored, for example `Mail.ReadWrite` for Outlook. See [Security](/security#tenant-profiles-and-cross-tenant-restore).
- **Clients and throttling.** Each cross-tenant restore builds its own Graph and S3 clients and releases them when it ends, also on failure. The instance's `onStorageRequest` observer still receives every S3 request. The instance's `throttleCoordinator` does not apply: the destination tenant has its own Graph budget, so its cooldowns are kept in memory for that restore.
- **Lease.** The restore takes the source owner's lease in the bucket it reads. See [Concurrent operations](#concurrent-operations).

## Bucket override

`s3Bucket` points an instance at a copy of its tenant's bucket under another name, such as an AWS S3 or Backblaze B2 replica, whose bucket names are global and cannot match the primary.

```ts
const replica = createAtlasInstance({
  tenantId: '<tenant-id>',
  clientId: '<client-id>',
  clientSecret: '<client-secret>',
  s3Endpoint: 'https://s3.eu-north-1.amazonaws.com',
  s3Region: 'eu-north-1',
  s3AccessKey: '<read-only-access-key>',
  s3SecretKey: '<read-only-secret-key>',
  s3Bucket: '<bucket>',
  encryptionPassphrase: '<passphrase>',
});
await replica.validate(); // HeadBucket on the replica bucket
const report = await replica.outlook.verify('<snapshot-id>');
```

- Every method reads and writes `s3Bucket` instead of `atlas-{tenantId}`. The tenant ID still derives the key that wraps the data key, so the copy opens with the same passphrase.
- The override is bound to `tenantId`. Any call that would open another tenant's bucket on this instance throws `ConfigError`, and a cross-tenant restore reads the source backup from `s3Bucket` without applying it to the destination tenant.
- A missing `s3Bucket` is never created. Operations that would create the bucket throw `ConfigError`.
- Read methods (`verify`, `list*`, `status`, `save`, `getStorageUsage`, and the reads of a restore) work with read-only credentials and write nothing to the bucket. `checkStorage()` writes and removes one probe object, so it needs write access.

See [Bucket override](/configuration#bucket-override) for the CLI equivalents.

## Concurrent operations

Run one operation at a time per tenant unless you have a reason not to. Each backup, restore, or save sends many Microsoft Graph requests, and running mailboxes through `Promise.all` multiplies the request rate and triggers throttling. Atlas retries throttled requests, but a sequential loop finishes sooner and more predictably.

```ts
const mailboxIds = ['alice@example.com', 'bob@example.com', 'carol@example.com'];

for (const mailboxId of mailboxIds) {
  const result = await atlas.outlook.backup(mailboxId);
  console.log(`${mailboxId}: snapshot ${result.snapshot.id}`);
}
```

From a shell, list mailboxes with `atlas outlook mailboxes` and run `atlas outlook backup -m <id>` for each one from your scheduler. The CLI handles one mailbox per invocation.

Atlas has no scheduler, so running operations at the same time is your decision. Atlas refuses the one overlap that damages backup state, two operations on the same mailbox, drive owner, site, or team. You own the remaining rules below.

### One operation per owner

Every backup, restore, version restore, deletion, prune, and quarantine takes a lease on its owner before it reads or writes that owner's state, and holds it until it ends. A second operation on that owner rejects with `OwnerBusyError` (`ATLAS_OWNER_BUSY`, CLI exit `12`) before writing anything:

```ts
import { OwnerBusyError } from '@wisecom/atlas-sdk';

try {
  await atlas.onedrive.backup(ownerId);
} catch (err) {
  if (!(err instanceof OwnerBusyError)) throw err;
  // err.held_by_operation: 'backup' | 'delete' | 'quarantine' | 'restore' | 'purge' | 'rewrap' | 'bootstrap'
  // err.lease_expires_at: ISO 8601
  await requeue(ownerId, { notBefore: err.lease_expires_at });
}
```

- **Scope.** A lease covers one workload and one owner. Mail, contacts, calendar, and OneDrive of one user are four leases and do not block each other, and neither do two owners.
- **A killed process** cannot release its lease. The owner stays busy until it expires, at most 10 minutes after the last renewal, and `lease_expires_at` says when. The next operation then takes it over, and of several waiting runs exactly one starts. A lease object that is not valid lease JSON is replaced the same way. One written by a newer Atlas is never replaced: the operation rejects with `ATLAS_FORMAT_UNSUPPORTED`.
- **A lost lease.** Before each write that advances durable state (the manifest or index, the sync checkpoint, a Teams checkpoint, a deletion), the run checks its lease without reading storage. If a renewal found another holder or no lease, or the lease ran out because storage was unreachable for its whole lifetime, the run rejects with `OwnerLeaseLostError` and commits nothing further. `OwnerLeaseLostError` is an `OwnerBusyError` with the same code and exit status, because the remedy is the same. Content already uploaded stays and is deduplicated by the next run. A failed renewal alone loses nothing: it is retried every minute, and the check starts failing 30 seconds before the unrenewed expiry. The lease is read back every minute and rewritten every 5 minutes, so a held hour leaves at most 14 versions in a versioned bucket.
- **SharePoint subsites.** With `includeSubsites: true`, each site takes its own lease. A busy subsite does not stop the others: its result has `summary.healthy: false` and the busy error in `summary.errors`. A busy root site rejects the call.
- **Tenant-wide runs.** `atlas teams backup --all` and the tenant-wide Outlook backup report a busy team or mailbox as that owner's failure and continue.

::: details Lease protocol

| Property | Value                                                                                                                                                                                                                                                                                                                  |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Object   | One plain JSON object per workload and owner, not encrypted, so operations without the tenant key can take it. See [Owner leases](/operations/storage-layout#owner-leases) for the paths and what it reveals                                                                                                           |
| Body     | A random ID for the run, the operation (`backup`, `delete`, `quarantine`, `restore`, or `purge` and `rewrap` on the tenant lease), `acquired_at`, and `expires_at`. No host name, user name, or process ID                                                                                                             |
| Acquire  | A create-only write (`If-None-Match: *`), then a read to confirm this run is the holder: one `PUT` and one `GET`                                                                                                                                                                                                       |
| Lifetime | 10 minutes after the last write                                                                                                                                                                                                                                                                                        |
| Renewal  | Every 60 seconds: one `GET` to confirm the lease is still this run's. Every 5 minutes: one `PUT` with `If-Match` on the ETag just read, at most 14 versions per held hour. The timer does not keep the Node.js process alive                                                                                           |
| Takeover | An expired lease is replaced by compare-and-swap                                                                                                                                                                                                                                                                       |
| Release  | When the operation ends with a result, an error, or a cancellation: one `GET`, and one `DELETE` if the lease is still this run's. If the delete is refused, one `PUT` with `If-Match` marks it released, and the next operation takes it at once. A failed release is logged and never replaces the operation's result |
| Cost     | Requests per run and per minute, never per object                                                                                                                                                                                                                                                                      |
| :::      |

### Tenant lease

`purgeTenantData()`, `rewrapDataKey()`, and the `keys` methods take one lease for the whole tenant, stored at `_meta/tenant-lease.json` with the tenant ID as its owner ID, renewed every 5 minutes and released when the call ends, also on failure.

- The tenant call writes its lease, then lists every owner lease of the tenant. Any live owner lease makes it reject with `OwnerBusyError` before it writes anything else, naming one busy owner in `workload` and `owner_id`.
- Every owner operation does the reverse: after writing its own lease it reads the tenant lease, and a live one makes it release its own and reject with `OwnerBusyError`, `held_by_operation` set to `purge` or `rewrap`.
- Because each side writes before it reads, two calls that start at the same moment cannot both proceed. An owner lease that has expired, was released, or does not parse does not block the tenant call.
- A tenant lease whose purge was killed expires 10 minutes after its last renewal and blocks the tenant's owner operations until then.
- Cost: one extra `GET` per owner acquire. The tenant call lists each workload's lease prefix, a listing of that workload's `_meta/` tree, so its cost grows with the number of owners.

### What Atlas makes safe

Operations on different owners of one tenant can run at once, on one instance or in separate processes against the same bucket. Content, manifests, sync checkpoints, version indexes, and staging objects are kept per mailbox, drive owner, or site. The tenant-wide objects are written safely:

| Object                   | How concurrent writers are handled                                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `_meta/dek.enc`          | Created with `If-None-Match: *`. A run that loses the race adopts the stored key                                                                                   |
| `identity-registry.json` | Every write is a compare-and-swap on the ETag. A losing writer re-reads and re-applies its change, up to 8 attempts                                                |
| The tenant bucket        | A run that loses the `CreateBucket` race uses the bucket the other run created                                                                                     |
| Object Lock retention    | Applied to each object a run writes. No run changes the bucket's lock configuration. A lease is never written with retention                                       |
| Per-owner state          | Sync checkpoints, the Outlook `latest.json` pointer, version indexes, staging objects, and Teams checkpoints are written only by the run holding the owner's lease |

These conditional writes, the lease included, need a backend that enforces `If-Match` and `If-None-Match`. Every SDK method that writes probes the bucket once per instance before its first conditional write, and throws `ConditionalWritesNotEnforcedError` on a backend that does not, unless the instance has an [`ownerExclusion`](#exclusion-supplied-by-the-host). `checkStorage()` and `atlas storage-check` run the same probe and report it. See [Atlas refuses a backend that does not enforce them](/self-hosting/storage#atlas-refuses-a-backend-that-does-not-enforce-them).

### What the host must guarantee

- **Restores and leases.** Restore takes the source owner's lease in the bucket it reads, also for a cross-tenant restore, so it never runs next to a backup, deletion, quarantine, or second restore of that owner. A restore whose storage credentials cannot write the lease (HTTP `403`) still runs, without a lease, and logs `concurrent-run protection is off for this restore`; a backup, deletion, or second restore of that owner is then not refused. A live lease held by another operation still refuses the restore, owner or tenant, because reading a lease needs no write access.
- **Readers take no lease.** Save, verify, status, and the listings only read, so they can run next to a backup of the same owner. A deletion or quarantine running at the same time can remove the snapshot they are reading.
- **Clocks.** Keep the clocks of hosts that share a bucket within a few minutes of each other. A host whose clock is ahead by more than the time left on a live lease (5 to 10 minutes in steady state) sees it as expired and takes over a running operation. The displaced run notices within 60 seconds and stops before its next commit, but both ran for that long.
- **Backends that ignore write conditions** are refused. A backup, restore, deletion, quarantine, or key re-wrap throws `ConditionalWritesNotEnforcedError` before it takes a lease or writes a key. If the probe cannot run, for example with read-only credentials, Atlas logs a warning and continues without the check. To run on such a backend, supply an [`ownerExclusion`](#exclusion-supplied-by-the-host).
- **Mixed versions.** A host running an Atlas version older than the lease does not see it. Upgrade every host that writes to a bucket before relying on it.
- **Disposal.** Let operations finish or cancel them before `dispose()`. See [Instance lifecycle](#instance-lifecycle).

### Exclusion supplied by the host

```ts
import type { OwnerExclusion } from '@wisecom/atlas-sdk';

const ownerExclusion: OwnerExclusion = {
  async acquire({ tenantId, workload, ownerId, operation }) {
    // Your scheduler's own claim: per owner, or the whole tenant for workload 'tenant'.
    const claim = await jobs.tryClaim(tenantId, workload, ownerId, operation);
    if (!claim) return { acquired: false };
    return { acquired: true, release: () => claim.release(), isHeld: () => claim.isValid() };
  },
};

const atlas = createAtlasInstance({ ...config, ownerExclusion });
```

`ownerExclusion` replaces the storage owner lease with your exclusion. Use it when your host already keeps operations apart per owner and the storage backend cannot enforce conditional writes on a versioned bucket. See [Backends without conditional writes](/self-hosting/storage#backends-without-conditional-writes). Without it, Atlas keeps the lease and refuses such a backend.

| Call                     | When Atlas makes it                                                                                                                                                                                                                                                                       |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `acquire(request)`       | Wherever it would take a lease: each backup, restore, version restore, deletion, and quarantine for its owner; `purgeTenantData()`, `rewrapDataKey()`, and the `keys` methods for the tenant scope; and creating a new tenant's data key, as `operation: 'bootstrap'` on the tenant scope |
| `isHeld()` on the grant  | Optional. Before each write that advances durable state. `false` stops the run with `OwnerLeaseLostError` before that write                                                                                                                                                               |
| `release()` on the grant | Once, when the operation ends with a result, an error, or a cancellation. A rejection is logged and never replaces the result                                                                                                                                                             |

`request` is `{ tenantId, workload, ownerId, operation }`. For the tenant scope `workload` is `'tenant'` and `ownerId` is the tenant ID. Answering `{ acquired: false, heldByOperation?, busyUntil? }` makes the operation reject with `OwnerBusyError` before it writes anything, with `held_by_operation` and `lease_expires_at` taken from those fields. A rejected `acquire` fails the operation with your error. Atlas never retries either.

Your exclusion must hold these rules across every process that writes the tenant. Atlas cannot check them:

- Two grants for the same `workload` and `ownerId` never overlap.
- A `tenant` grant never overlaps any other grant of the same tenant.
- A grant stays valid until `release()`, or until `isHeld()` returns `false`.

With `ownerExclusion` set:

- No lease object is written or read. A versioned bucket keeps no lease versions or delete markers, and a restore with read-only credentials holds your grant instead of running unprotected.
- No conditional header reaches the backend. Atlas checks create-only and compare-and-swap writes itself. [Backends without conditional writes](/self-hosting/storage#backends-without-conditional-writes) lists what that keeps and what it no longer guarantees across processes.
- The first operation on a new tenant holds the tenant scope while it creates the data key. Operations in one instance wait for each other; one in another process that is refused the scope rejects with `OwnerBusyError` and succeeds once the key exists.
- `checkStorage()` reports `writerExclusion: 'host_exclusion'`.

### Sharing throttle cooldowns

When Microsoft Graph throttles a request, Atlas pauses the matching request pool until the cooldown ends. The default coordinator keeps those cooldowns in memory, so each process only learns about the throttling it receives itself. Supply a `throttleCoordinator` when several processes work on the same tenant:

```ts
import type { ThrottleCoordinator } from '@wisecom/atlas-sdk';

// A coordinator backed by state every worker for this tenant can see.
const throttleCoordinator: ThrottleCoordinator = {
  async wait(pool) {
    await sharedCooldowns.waitUntilClear(tenantId, pool);
  },
  raise(pool, retry_after_ms) {
    sharedCooldowns.extend(tenantId, pool, Date.now() + retry_after_ms).catch((err) => {
      console.warn('could not share the cooldown', err);
    });
  },
};

const atlas = createAtlasInstance({ ...config, throttleCoordinator });
```

| Call                                  | When Atlas makes it                                                          |
| ------------------------------------- | ---------------------------------------------------------------------------- |
| `wait(pool, scope?)`                  | Before every HTTP attempt made through a Graph connector                     |
| `raise(pool, retry_after_ms, scope?)` | On every `429`, with Graph's `Retry-After`, or 30 seconds when there is none |

- `pool` is a `GraphServicePool`: `outlook`, `sharepoint_onedrive`, `identity`, or `teams`. `scope` is a `ThrottleScope`, `{ ownerId }`: the normalized mailbox ID on Outlook requests and the normalized team ID on Teams requests. Listing the tenant's teams, and drive and identity requests, pass no scope.
- Coordinated calls: mailbox backup and restore, mailbox discovery, user lookups, every Teams call, and every OneDrive and SharePoint connector call. Drive downloads from pre-authenticated URLs, whole or chunked, and resumable upload chunks are coordinated on `sharepoint_onedrive` as well: each attempt waits, and a `429` or `503` with `Retry-After` raises the cooldown. Their own retry backoff applies on top.
- The default coordinator keeps one cooldown per pool, plus one per mailbox for `outlook` and one per team for `teams`. See [Throttle handling](/operations/graph-rate-limits#throttle-handling) for what each cooldown pauses.
- A coordinator written against the two-argument form (`wait(pool)`, `raise(pool, retry_after_ms)`) keeps working. It ignores the scope, so it treats every Outlook or Teams throttle as pool-wide.

Rules for your implementation:

- `wait` runs before every attempt. Answer it from local state, such as a cached cooldown deadline, not a network round trip.
- Cooldowns must not add up: a shorter `raise` never shortens a longer cooldown already in force.
- A supplied coordinator fails open. If `wait` rejects, Atlas sends the request anyway. If `raise` throws or rejects, Atlas logs a warning and keeps backing off on Graph's own `Retry-After`. An outage of your shared state costs coordination, not the operation.
- Per-mailbox request windows, in-flight limits, and Teams pacing stay inside each instance whatever coordinator is used. Set `teamsPacingShare` so the processes of one tenant split its Teams budget. See [Teams pacing](/teams-backup#pacing).

## Graph cost tracking

`outlook.backup`, `outlook.restore`, `outlook.restoreMailbox`, `outlook.save`, `outlook.saveMailbox`, `outlook.checkMailboxStatus`, `calendar.checkStatus`, `contacts.checkStatus`, and `teams.backup` return `graphCost`, the Microsoft Graph requests they made, broken down by request pool.

```ts
const result = await atlas.outlook.backup('user@example.com');

console.log(result.graphCost);
// {
//   requestsTotal: 852,
//   byService: {
//     outlook: { requests: 847, resourceUnits: 847, uploadBytes: 0 },
//     identity: { requests: 5, resourceUnits: 5, uploadBytes: 0 },
//   },
//   requestsByType: {
//     // Keys are request-type labels, recorded exactly as Atlas emits them.
//     delta_sync: 312, fetch_attachments: 530,
//     list_folders: 5, mailbox_exists: 2, list_users: 3,
//   },
//   elapsedMs: 45200,
// }
```

The values are illustrative.

- For a method that takes a mailbox address, the count includes the lookup of its object ID.
- Other methods use quota without reporting it. `listAvailableMailboxes()` lists users, and `listSnapshots`, `deleteMailboxData`, and `getMailboxStats` look up an address once, cached after the first call. Budget for them separately.

### What counts

Each request is counted once, as it is sent:

- **Every page.** An incremental sync that follows `@odata.nextLink` across 40 pages counts 40.
- **Every attempt.** A call throttled twice and then succeeding counts 3.
- **Every request inside a `$batch`.** Microsoft Graph charges each sub-request against the mailbox's limits, so a batch of 20 counts 20, and a resend of the 5 still pending counts 5. Reaction and pin capture (`fetch_extended_properties`) is the only batched read.

`requestsByType` labels each request with the operation that issued it. A paginated `delta_sync` shows all its pages under one label.

### Cost when an operation fails

A failed run can be the most expensive run in a job: a sync that fails on page 400, or a request that spends its whole retry budget throttled, may use more quota than any successful run. The cost is attached to the thrown error and read with `getGraphCost`:

```ts
import { createAtlasInstance, getGraphCost } from '@wisecom/atlas-sdk';

try {
  const result = await atlas.outlook.backup('user@example.com');
  recordCost(result.graphCost);
} catch (err) {
  // Requests spent before the failure. Undefined when the error did not come from a tracked SDK operation.
  const cost = getGraphCost(err);
  if (cost) recordCost(cost);
  throw err;
}
```

The error is rethrown unchanged, so `instanceof` checks and catch filters keep working. The cost is a non-enumerable property, so logging and serialization are unaffected.

::: danger
A scheduler that reads cost only on success treats the most expensive runs as free. It then queues the next mailbox into a tenant that is already throttled, which draws another throttling response and extends the throttle.
:::

### OperationCost type

```ts
interface OperationCost {
  requestsTotal: number;
  byService: Partial<Record<GraphServicePool, ServicePoolCost>>;
  requestsByType: Record<string, number>;
  elapsedMs: number;
}

interface ServicePoolCost {
  requests: number; // API calls made against this pool
  resourceUnits: number; // Resource units used. Equals requests for the flat-cost Outlook pool
  uploadBytes: number; // Request body bytes. Relevant for the Outlook 150 MB per 5 minute limit
}

type GraphServicePool = 'outlook' | 'sharepoint_onedrive' | 'identity' | 'teams';
```

`byService` lists only the pools the operation used. A mail backup usually has `outlook` and `identity` entries.

### GRAPH_SERVICE_LIMITS

The published Microsoft Graph limits are exported as a constant, so a scheduler can use the same values as Atlas. Pool names stay as keys, so `GRAPH_SERVICE_LIMITS[pool]` works with a pool name read from `byService`.

```ts
import { GRAPH_SERVICE_LIMITS } from '@wisecom/atlas-sdk';

const outlook = GRAPH_SERVICE_LIMITS.outlook;
// outlook.requestsPerWindow      => 10,000
// outlook.windowDurationMs       => 600,000 (10 min)
// outlook.maxConcurrentRequests  => 4

const sp = GRAPH_SERVICE_LIMITS.sharepoint_onedrive;
// sp.resourceUnitsPerMinute['0-1000'] => 1,250
// sp.deltaWithTokenCost               => 1

const identity = GRAPH_SERVICE_LIMITS.identity;
// identity.resourceUnitsPer10s['L']   => 8,000
// identity.usersListCost              => 2
```

See [Graph API rate limits](/operations/graph-rate-limits) for all pool limits, cost models, and Microsoft documentation links.

### Scheduling example

A common pattern is one queued job per mailbox, with `graphCost` setting a cooldown before the next job starts. This example uses pg-boss 10 or later, whose `work` handler receives an array of jobs:

```ts
import { createAtlasInstance, getGraphCost, GRAPH_SERVICE_LIMITS } from '@wisecom/atlas-sdk';
import type { OperationCost } from '@wisecom/atlas-sdk';
import PgBoss from 'pg-boss';

const boss = new PgBoss(DATABASE_URL);
await boss.start();

await boss.work('backup-mailbox', async ([job]) => {
  // The job carries IDs only. Load credentials from your secret store at run time.
  const { tenantId, mailboxId } = job.data;
  await using atlas = createAtlasInstance(await loadTenantConfig(tenantId));

  let result;
  try {
    result = await atlas.outlook.backup(mailboxId);
  } catch (err) {
    // A failed run still used quota. Record it, then let pg-boss apply its retryLimit.
    await recordCost(mailboxId, getGraphCost(err));
    throw err;
  }

  await recordCost(mailboxId, result.graphCost);

  // Interruptions and folder errors return normally. Fail the job so pg-boss retries it.
  if (result.summary.interrupted || result.summary.folderErrors.length > 0) {
    throw new Error(`Partial backup of ${mailboxId}: ${result.summary.folderErrors.join('; ')}`);
  }

  // Cooldown from the Outlook pool limit, the bottleneck for mail backup
  const outlookLimits = GRAPH_SERVICE_LIMITS.outlook;
  const outlookUsed = result.graphCost?.byService.outlook?.requests ?? 0;
  const usageRatio = outlookUsed / outlookLimits.requestsPerWindow;
  const cooldownMs = Math.ceil(usageRatio * outlookLimits.windowDurationMs);

  // Re-enqueue only after success. Failures retry through pg-boss, so a permanent error
  // such as WrongPassphraseError cannot loop.
  await boss.send('backup-mailbox', job.data, {
    startAfter: new Date(Date.now() + cooldownMs),
  });
});

async function recordCost(mailboxId: string, cost: OperationCost | undefined): Promise<void> {
  if (!cost) return;
  await db.query(
    `INSERT INTO backup_costs
       (mailbox_id, outlook_requests, identity_requests, elapsed_ms, completed_at)
     VALUES ($1, $2, $3, $4, NOW())`,
    [
      mailboxId,
      cost.byService.outlook?.requests ?? 0,
      cost.byService.identity?.requests ?? 0,
      cost.elapsedMs,
    ],
  );
}
```

- The Outlook limit applies per mailbox, so each mailbox's cooldown is independent. Workers for different mailboxes do not share Outlook quota.
- The `sharepoint_onedrive` limit applies per tenant. For OneDrive jobs, add up `resourceUnits` across the tenant's owners and compare the total with `GRAPH_SERVICE_LIMITS.sharepoint_onedrive.resourceUnitsPerMinute['<tier>']` before scheduling the next job.

## Missing snapshots

An Outlook, OneDrive, or SharePoint snapshot is restored together with the older snapshots it was built on. When the manifest of one of them is gone, `restore`, `save`, `verify`, `listSnapshotItems`, and `readMessage` by message ID reject with `SnapshotChainGapError`, a subclass of `UnreadableObjectsError` with the same `ATLAS_CONTENT_UNREADABLE` code. For a call that already handles `UnreadableObjectsError` nothing changes.

```ts
import { SnapshotChainGapError } from '@wisecom/atlas-sdk';

try {
  await atlas.onedrive.restore('owner-id', { snapshotId });
} catch (err) {
  if (!(err instanceof SnapshotChainGapError)) throw err;
  console.warn('Missing snapshots', err.missing_snapshot_ids);
  const partial = await atlas.onedrive.restore('owner-id', { snapshotId, allowIncomplete: true });
  console.warn('Restored without', partial.missingSnapshotIds);
}
```

- **`missingSnapshotIds`** is set only on a result that went on without snapshots. Treat that result as partial, also when `errors` is empty. Items only a missing snapshot recorded are left out, and items it recorded as deleted or changed are in an older state.
- **`chainUnverified`** is `true` when a manifest in the chain does not record what it was built on, because Atlas 7.6.1 or earlier wrote it, or when `startDate` leaves out the start of the chain. A missing snapshot could then not be ruled out. It is not an error: the result is the one earlier releases returned.
- **The next `backup`** reads everything in full, says why in `summary.warnings`, and writes a snapshot that needs no older one. Until then `checkStatus` and `checkMailboxStatus` report `isUpToDate: false`.

See [An older snapshot is missing](/troubleshooting#an-older-snapshot-is-missing) for causes and recovery.

## Damaged stored objects

A snapshot manifest, a Teams snapshot index, or a OneDrive or SharePoint version index can exist and still fail to decrypt, parse, or name the path it sits under. Atlas reports each one by object path with code `ATLAS_CONTENT_UNREADABLE`, never as an empty result.

```ts
import { UnreadableObjectsError } from '@wisecom/atlas-sdk';

try {
  const snapshots = await atlas.onedrive.listSnapshots('user@example.com');
} catch (err) {
  if (!(err instanceof UnreadableObjectsError)) throw err;
  const readable = err.partial_result ?? []; // camelCase rows, as listSnapshots returns them
  for (const key of err.unreadable_keys) {
    console.warn(`Damaged backup object ${key}`);
  }
}

const status = await atlas.onedrive.checkStatus('user@example.com');
for (const key of status.unreadableKeys ?? []) {
  await atlas.onedrive.quarantine(key); // after checking bucket versioning for an intact copy
}
```

| Call                                                 | What it does                                                                                                                                                                                                                                                              |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `listSnapshots`, `listMailboxes`, `listFileVersions` | Rejects with `UnreadableObjectsError`. `unreadable_keys` names the damaged objects, `partial_result` holds everything readable, in the call's camelCase shape. It is not enumerable, so logging or serialising the error leaves the rows out                              |
| `listSnapshotItems`                                  | Rejects with `UnreadableObjectsError` on the first page when the snapshot's chain may need the damaged manifest. No `partial_result`                                                                                                                                      |
| Calendar, Contacts, and Teams `getSnapshot`          | Rejects with `UnreadableObjectsError` naming the key only when the requested manifest or index is damaged                                                                                                                                                                 |
| Calendar and Contacts `getStats`                     | Rejects with `UnreadableObjectsError` naming the newest manifest, or a manifest without a summary row, when it is damaged. Rejects with `NotFoundError` when the newest manifest is removed while it reads                                                                |
| `checkStatus`, `checkMailboxStatus`                  | Resolves. `unreadableKeys` names the damaged manifests, and `lastSnapshotId` is the newest readable one                                                                                                                                                                   |
| `backup`                                             | Resolves. `summary.unreadableKeys` names the damaged manifests the run skipped                                                                                                                                                                                            |
| OneDrive and SharePoint `restore`, `save`, `verify`  | Resolve with `unreadableKeys` when the damaged manifest is newer than the target. Reject with `UnreadableObjectsError` when the target's chain may need it                                                                                                                |
| Outlook `restore`, `save`, `verify`, `readMessage`   | Reject with `UnreadableObjectsError` while any manifest of the mailbox is damaged                                                                                                                                                                                         |
| `restoreVersion`                                     | Rejects with `UnreadableObjectsError` while any version index object of the owner or site is damaged                                                                                                                                                                      |
| Teams `listSnapshots`, `status`                      | Resolve. `listSnapshots` names damaged indexes in `unreadableKeys`. `status` names damaged indexes and channel cursors in `unreadableKeys`, and the indexes alone in `unreadableIndexKeys`; only those need `quarantine`, since the next backup rewrites a damaged cursor |

The listings reject rather than resolve because an array has nowhere to carry the keys. The error's own fields are snake_case, like every error property.

`quarantine(storageKey)` exists on every workload namespace. It moves the object to `_quarantine/{storageKey}` and resolves with `{ storageKey, quarantineKey, kind, reason }`, where `kind` is `manifest` or `version_index`.

- Teams accepts snapshot index keys only (`teams/manifests/{team_id}/{snapshot_id}.json`).
- It rejects with `NotFoundError` when nothing is stored at the key or the object reads cleanly.
- It rejects with `ObjectLockRetainedError` when retention refuses the removal. The quarantined copy then stays next to the original.

See [Damaged manifests and version indexes](../troubleshooting.md#damaged-manifests-and-version-indexes) for why some restores refuse and how to recover.

## Errors

Every deliberate Atlas failure is an `AtlasError` with a stable `code`. Branch on the class or the code, never on the message, because wording changes between releases.

```ts
import { AtlasError, MailboxNotLicensedError, WrongPassphraseError } from '@wisecom/atlas-sdk';

try {
  await atlas.outlook.backup('user@example.com');
} catch (err) {
  if (err instanceof MailboxNotLicensedError) {
    await reassignLicense('user@example.com'); // then schedule a new run
  } else if (err instanceof WrongPassphraseError) {
    logger.error('Passphrase rejected. Do not retry with the same passphrase', { code: err.code });
  } else if (err instanceof AtlasError) {
    logger.error('Atlas backup failed', { code: err.code });
  }
  throw err;
}
```

| Class                               | `code`                       | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AtlasError`                        | any of the below             | Base class. Catch it to separate deliberate failures from bugs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `AuthError`                         | `ATLAS_AUTH_DENIED`          | Microsoft Graph or storage refused the call: missing permission or admin consent. Also thrown when Microsoft Entra ID refuses the Graph token request: wrong tenant, client ID, client secret, or certificate                                                                                                                                                                                                                                                                                                                                                                                    |
| `MissingGraphPermissionsError`      | `ATLAS_AUTH_DENIED`          | Subclass of `AuthError`: Graph answered 403 with a missing-grant code and nothing showed the grant working. `permissions` names what to grant                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `GraphAccessRefusedError`           | `ATLAS_ACCESS_REFUSED`       | Graph refused one site, drive, or mailbox, or it is locked or archived. Permanent for that resource, not an `AuthError`. See [Graph failures](#graph-failures)                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `GraphUnavailableError`             | `ATLAS_GRAPH_UNAVAILABLE`    | Graph answered 408, 500, 502, 503, or 504, answered 200 with a JSON body that did not parse, or the connection failed or timed out, until retries ran out. Also a run's [first read](/operations/reliability#first-reads-of-a-run) that answered a 404, 400, or other 4xx on all 3 reads for an owner that exists, with `status_code` and `graph_code` naming it. Also covers a Graph token request that Microsoft Entra ID did not answer, or answered with 408, 429, a 5xx, or `temporarily_unavailable`, until retries ran out. Transient. See [Graph failures](#graph-failures) |
| `ListingIncompleteError`            | `ATLAS_LISTING_INCOMPLETE`   | A listing of calendars, contact folders, mail folders, or teams held fewer items than Microsoft Graph's `@odata.count`, or carried no count, or a calendar listing left out the mailbox's default calendar. The backup stopped before it read or wrote anything. A Calendar or Contacts restore does not throw it: it reports it in `errors` for each entry of the target calendar or folder it could not list in full. See [Unit listings that end early](/operations/reliability#unit-listings)                                                                                   |
| `ThrottledError`                    | `ATLAS_THROTTLED`            | Graph kept throttling (429, or SharePoint's 509) until retries ran out. See `retry_after_ms` below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `MailboxNotLicensedError`           | `ATLAS_MAILBOX_NOT_LICENSED` | No Exchange Online license, so Graph does not serve the mailbox                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `NotFoundError`                     | `ATLAS_NOT_FOUND`            | Snapshot, mailbox, drive, site, or object does not exist, or a folder, file, or message selector matched nothing. For a mailbox or drive owner, only after the 404 repeated on 3 reads, or on Graph's "no OneDrive" answer                                                                                                                                                                                                                                                                                                                                                          |
| `DataKeyMissingError`               | `ATLAS_NOT_FOUND`            | Subclass of `NotFoundError`, so test for it first: the bucket holds backups but `_meta/dek.enc` is gone. Thrown by a backup before it writes anything, and by every method that decrypts. `key` names the missing object and `found_key` one object it encrypted. See [Missing data key](/troubleshooting#missing-data-key)                                                                                                                                                                                                                                                         |
| `WrongPassphraseError`              | `ATLAS_WRONG_PASSPHRASE`     | The passphrase could not unwrap the data key. A damaged content object is a per-file entry in a restore result's `errors`, not this error                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `ObjectLockRetainedError`           | `ATLAS_OBJECT_LOCK_RETAINED` | The object is under retention or a legal hold. `key` is set                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `StorageError`                      | `ATLAS_STORAGE_FAILURE`      | Storage failed for a reason other than permission, retention, or absence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `StorageUnavailableError`           | `ATLAS_STORAGE_UNAVAILABLE`  | The S3 endpoint never answered: the connection was refused or did not open, or the socket stayed silent past `s3IdleTimeoutMs`, on every attempt. An answer that stalls or breaks off in its body raises it too. For a OneDrive or SharePoint file read as a stream, `attempts` is then 1. An HTTP answer, even a 5xx, is not this error. Transient. See [S3 timeouts and retries](/self-hosting/storage#s3-timeouts-and-retries)                                                                                                                                                   |
| `StorageFullError`                  | `ATLAS_STORAGE_FULL`         | The backend explicitly reported insufficient storage or an exceeded quota. Free space or raise the quota before retrying. In a multi-owner backup, `unattempted_owners` holds the owners the run did not start, `failed_owner` the one whose run met the refusal, and `completed_results` the results of the owners it finished before.                                                                                                                                                                                                                                             |
| `PreconditionFailedError`           | `ATLAS_STORAGE_FAILURE`      | A conditional write lost a race (HTTP 412)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `StoredObjectConflictError`         | `ATLAS_STORAGE_FAILURE`      | A create-only manifest or index write found a different object at its path and left it in place. `key` is set. A new run uses a new snapshot ID                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `ConfigError`                       | `ATLAS_CONFIG_INVALID`       | Credentials, endpoint, passphrase, option, or tenant is missing or unusable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `ObjectLockVersioningDisabledError` | `ATLAS_CONFIG_INVALID`       | Retention requested, but bucket versioning is off                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `ObjectLockUnsupportedError`        | `ATLAS_CONFIG_INVALID`       | Retention requested, but the bucket has no Object Lock                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `ObjectLockModeRejectedError`       | `ATLAS_CONFIG_INVALID`       | The backend rejected the requested retention mode                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `ConditionalWritesNotEnforcedError` | `ATLAS_CONFIG_INVALID`       | The storage backend does not enforce conditional writes, so Atlas refused to write to the bucket. `bucket` and `violations` are set. No lease, key, or backup data was written. See [Conditional writes not enforced](/troubleshooting#conditional-writes-not-enforced)                                                                                                                                                                                                                                                                                                             |
| `RefusedWriteError`                 | `ATLAS_WRITE_REFUSED`        | Atlas refused to store a manifest, index, or checkpoint it built: too large for one JSON document, rejected by its own reader's checks, or not decrypting back. Nothing was written. `key` is set. See [Refused and unconfirmed metadata writes](/troubleshooting#refused-and-unconfirmed-metadata-writes)                                                                                                                                                                                                                                                                          |
| `UnreadableContentError`            | `ATLAS_CONTENT_UNREADABLE`   | Stored data or MIME content could not be decoded. Not exported                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `UnreadableObjectsError`            | `ATLAS_CONTENT_UNREADABLE`   | Named manifests or version indexes could not be read. See `unreadable_keys` and [Damaged stored objects](#damaged-stored-objects)                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `SnapshotChainGapError`             | `ATLAS_CONTENT_UNREADABLE`   | Subclass of `UnreadableObjectsError`: snapshots the requested one was built on are gone. `unreadable_keys` holds the keys their manifests had. See [Missing snapshots](#missing-snapshots)                                                                                                                                                                                                                                                                                                                                                                                          |
| `UnreadableStateError`              | `ATLAS_CONTENT_UNREADABLE`   | A sync-state object, such as a delta cursor or the identity registry, does not decrypt or parse, or names another owner. It is not backup data: every snapshot still restores. `key` names it, and `rebuilt_by_full_backup` is `true` where a `forceFull` backup does not read it and writes a new one. See [Delta cursor or identity registry cannot be read](/troubleshooting#delta-cursor-or-identity-registry-cannot-be-read)                                                                                                                                                   |
| `UnsupportedFormatVersionError`     | `ATLAS_FORMAT_UNSUPPORTED`   | Stored content was written by a newer Atlas format. Upgrade Atlas. Not exported                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `SnapshotNotNewestError`            | `ATLAS_SNAPSHOT_NOT_NEWEST`  | `deleteSnapshot` refused a snapshot that newer snapshots are built on. See `snapshot_id` and `newer_snapshot_ids`                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `OwnerBusyError`                    | `ATLAS_OWNER_BUSY`           | Another operation holds the mailbox, drive owner, site, or team, or a purge or key re-wrap holds the tenant. Nothing was written. See [Concurrent operations](#concurrent-operations)                                                                                                                                                                                                                                                                                                                                                                                               |
| `OwnerLeaseLostError`               | `ATLAS_OWNER_BUSY`           | Subclass of `OwnerBusyError`: this run lost its lease before a commit point, so it stopped without writing the manifest, checkpoint, or deletion that followed                                                                                                                                                                                                                                                                                                                                                                                                                      |

| Error                                                                       | Properties                                                                                                                                                                             |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| every `AtlasError`                                                          | `code`, and `cause` with the underlying Graph or AWS SDK error, for logging. Branching never depends on it                                                                             |
| `ThrottledError`                                                            | `retry_after_ms`, and `partial_result` when it stopped a backup, and `completed_results` when it stopped a SharePoint site tree                                                        |
| `GraphUnavailableError`                                                     | `status_code`, `graph_code`, `retries`, `elapsed_ms`, and `partial_result` when it stopped a backup, and `completed_results` when it stopped a SharePoint site tree                    |
| `StorageUnavailableError`                                                   | `attempts`                                                                                                                                                                             |
| `StorageFullError`                                                          | `unattempted_owners`, `failed_owner`, and `completed_results` when it stopped a SharePoint site tree                                                                                   |
| `ListingIncompleteError`                                                    | `listing`, `listed_count`, `reported_count` (`undefined` when no page carried a count), `missing` (the unit the listing left out, such as the default calendar, otherwise `undefined`) |
| `GraphAccessRefusedError`                                                   | `site_id`, `drive_id`, `owner_id`, `reason`, `status_code`, `graph_code`                                                                                                               |
| `MissingGraphPermissionsError`                                              | `permissions`, `status_code`, `graph_code`                                                                                                                                             |
| `OwnerBusyError`, `OwnerLeaseLostError`                                     | `workload`, `owner_id`, `held_by_operation`, `lease_expires_at`                                                                                                                        |
| `SnapshotNotNewestError`                                                    | `snapshot_id`, `newer_snapshot_ids`                                                                                                                                                    |
| `UnreadableObjectsError`                                                    | `unreadable_keys`, `partial_result`                                                                                                                                                    |
| `SnapshotChainGapError`                                                     | `missing_snapshot_ids`, `unreadable_keys`                                                                                                                                              |
| `UnreadableStateError`                                                      | `key`, `unreadable_keys` (`[key]`), `rebuilt_by_full_backup`                                                                                                                           |
| `ObjectLockRetainedError`, `StoredObjectConflictError`, `RefusedWriteError` | `key`                                                                                                                                                                                  |

**`ThrottledError`** is thrown when Microsoft Graph keeps throttling past 12 retries, when a call that has already waited 24 minutes would have to wait again, or at once when `Retry-After` is longer than one hour (the message then names the value). `retry_after_ms` is the last `Retry-After` Graph sent, in milliseconds, or `undefined` when it sent none. The CLI exits with code `3` for this error. [Retries and fail-safes](/operations/reliability#microsoft-graph-requests) lists the backoff, jitter, and wait budget in full.

**`WrongPassphraseError`** may also mean damage. AES-GCM reports a wrong key and damaged ciphertext as the same authentication failure; Atlas names the passphrase because it is the likelier cause and the only one an operator can act on. The raw crypto error stays in `cause`. If the passphrase is known to be correct for that tenant, treat the error as a possible integrity problem and run `atlas verify` on the snapshot.

### Graph failures

```ts
import { GraphAccessRefusedError, GraphUnavailableError, ThrottledError } from '@wisecom/atlas-sdk';

try {
  await atlas.sharepoint.backup(siteId);
} catch (err) {
  if (err instanceof GraphAccessRefusedError) {
    // Retrying returns the same answer. A container is unsupported; another site may need a
    // per-site grant first.
    if (err.reason === 'file_storage_container') markUnsupported(err.site_id);
    else if (err.reason === 'locked_or_archived') markLocked(err.site_id);
    else flagForGrantReview(err.site_id, err.graph_code);
  } else if (err instanceof GraphUnavailableError || err instanceof ThrottledError) {
    scheduleLater(err.code); // transient: back off at the run level
  } else {
    throw err;
  }
}
```

| Code                      | Retry?                                                                                                  | Fields                                                                                                                                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ATLAS_GRAPH_UNAVAILABLE` | Yes, later. The call already spent its retry budget                                                     | `status_code` (last HTTP status, `undefined` when no response arrived), `graph_code` (`undefined` without a response), `retries` (up to 12, fewer when the 24-minute wait budget ran out first), `elapsed_ms` |
| `ATLAS_ACCESS_REFUSED`    | Not as is. The refusal, lock, or missing per-site grant has to change first; a container is unsupported | `site_id`, `drive_id`, `owner_id` (what the call addressed, the others `undefined`), `reason`, `status_code`, `graph_code`                                                                                    |
| `ATLAS_AUTH_DENIED`       | No. Grant the permission first                                                                          | `MissingGraphPermissionsError` adds `permissions`, `status_code`, `graph_code`                                                                                                                                |

- **`GraphUnavailableError` messages are never empty.** They name the retry count, the elapsed time, the HTTP status when there was one, the Graph error code when Graph sent one, and an excerpt of the response body when Graph sent no message, or `no HTTP response` with the transport error when the connection failed:

  ```
  Microsoft Graph was unavailable after 12 retries over 1416 s: HTTP 504 -- UnknownError -- {"code":"UnknownError","message":"",...}
  ```

- An exhausted `429` or `509` stays `ThrottledError`. A failure Atlas does not retry, such as a `400`, `423`, or `507`, is rethrown unchanged.
- A `200` whose JSON body did not parse ends as `GraphUnavailableError` with `status_code` `200` and `graph_code` `undefined`, since the parse error is not a Graph code.
- The first read of a run is the exception: the Outlook mailbox existence check, the OneDrive drive listing, and the Calendar and Contacts listings. A `404`, `400`, or other unclassified `4xx` there is read again, 3 reads in about 6 s. One that persists for an owner who exists becomes `GraphUnavailableError` with `retries` set to `2` and the answer in `status_code` and `graph_code`. A `404` that persists for an owner whose directory record answers `404` too is `NotFoundError`. On OneDrive, `404 ResourceNotFound` ("User's mysite not found.") is `NotFoundError` on the first answer. See [The first read of a run](/operations/reliability#first-reads-of-a-run).
- Every workload's `backup` rejects with the first `GraphUnavailableError` or `ThrottledError` that is an outage. A call that spent its budget while Microsoft Graph answered for the same mailbox, drive, site, or team is [one failing item](/operations/reliability#one-failing-item): it lands in the result's errors, and the backup resolves. After an outage, no other Graph call of the run was sent. The snapshot of what the run finished is still written and the owner lease is released, so the next attempt resumes from the units that did not finish. See [When retries run out](/operations/reliability#when-retries-run-out-on-a-throttle).
- **`partial_result`** on that rejection is the result the backup would have resolved with, in the same camelCase shape, so a host still learns which snapshot was written and which units failed. For SharePoint it is the result of the site the outage stopped, one element of the array `backup()` resolves with. The sites finished before it are in `completed_results`, as described in [Drive backup](#drive-backup). It is not enumerable, so logging the error does not print it, and it is `undefined` on a `GraphUnavailableError` or `ThrottledError` from any other call. It does not include `graphCost`. For `outlook.backup` and `teams.backup`, the only backups that track cost, read what the stopped run spent with `getGraphCost(error)`, as in [Cost when an operation fails](#cost-when-an-operation-fails):

  ```ts
  try {
    await atlas.outlook.backup('user@example.com');
  } catch (error) {
    if (error instanceof GraphUnavailableError || error instanceof ThrottledError) {
      const partial = error.partial_result as OutlookBackupResult | undefined;
      const failed = partial?.summary.folderFailures.filter((folder) => folder.transient) ?? [];
      scheduleRetryLater(
        partial?.snapshot.id,
        failed.map((folder) => folder.folderPath),
      );
    }
    throw error;
  }
  ```

- A Graph token request that Microsoft Entra ID leaves unanswered, or answers with `408`, `429`, a `5xx`, or `temporarily_unavailable`, becomes `GraphUnavailableError` once retries run out, `429` included. Its `status_code` and `graph_code` are `undefined`, because the status is Entra's, not Graph's. The message starts `Microsoft Entra ID did not issue a Graph token`, and `cause` keeps Entra's answer.
- **`GraphAccessRefusedError`** is raised for a OneDrive or SharePoint `403` whose code does not name a missing permission, or, for SharePoint, a refused site while the same app can read the tenant's root site. A SharePoint Embedded container is the known case. It is also raised when a mailbox or OneDrive answers a missing-grant `403` while the app's token carries the permission, such as a mailbox an Exchange application access policy leaves out, with the mailbox or owner in `owner_id`, and when a whole site or drive answers `423`.
- **Outlook, Calendar, Contacts, and Teams** raise `MissingGraphPermissionsError` only for a `403` whose code is `accessDenied`, `ErrorAccessDenied`, or `Authorization_RequestDenied`, or `Forbidden` on a Teams call. On the first call into a mailbox, Atlas raises it only when it does not find the permission in the app's token. Any other `403` is not an `AuthError`: it fails the item, channel, or folder it answered, and the message names the code Graph sent. In a backup, a missing-permission code on one item is treated the same way when the app can read the item's mailbox or team. See [Which `403` responses stop a run](/operations/reliability#forbidden-responses).
- **`reason`** is `file_storage_container` when the refused site's URL is under `/contentstorage/`, the shape of a [SharePoint Embedded container](/sharepoint-backup#sharepoint-embedded-containers), `locked_or_archived` when a whole site or drive answered `423`, and `access_refused` otherwise. A site given by ID is refused before Atlas learns its URL, so a container backed up by ID reports `access_refused`. Use `listSites()`, whose results carry `kind`, or `isFileStorageContainerSite(webUrl)` on a URL from your own discovery, to skip containers before backing them up.
- **Telling the two SharePoint causes apart** costs at most one extra request: on a missing-grant `403`, Atlas sends one `GET /sites/root?$select=id` and reuses the answer for 10 minutes per instance. For a mailbox or OneDrive, Atlas reads the `roles` claim of its own access token, which costs no Graph request.

## Exports

`@wisecom/atlas-sdk` exports an explicit list. Internal domain types and ports are not exported. Infer other result types from `AtlasInstance` rather than importing internal models.

- **Factories and values:** `createAtlasInstance`, `createTenant`, `getGraphCost`, `getStorageUsageToken`, `GRAPH_SERVICE_LIMITS`, `isFileStorageContainerSite`
- **Tenant handles:** `AtlasTenant`, `AtlasTenantConfig`
- **Instance types:** `AtlasInstance`, `AtlasInstanceConfig`, `LogSink`, `LogFields`, `ThrottleCoordinator`, `ThrottleScope`
- **Sub-API types:** `OutlookApi`, `OneDriveApi`, `SharePointApi`, `TeamsApi`, `ContactsApi`, `CalendarApi`
- **Key management:** `KeysApi`, `KeysRewrapOptions`, `KeysPurgeOptions`
- **Workload options and results:** the `Outlook*`, `OneDriveSdk*`, `SharePointSdk*`, `TeamsSdk*`, `ContactsSdk*`, and `CalendarSdk*` types each API uses. Every named type in a method's options or result is exported
- **Operation control:** `SdkOperationOptions`, `OperationProgressEvent`, `OperationProgressCallback`, `OperationProgressPhase`
- **Storage usage:** `StorageUsage`, `StorageUsageTotals`, `StorageOwnerUsage`, `StorageUsageOptions`, `StorageUsageBreakdown`, `StorageUsageWorkload`, `LogicalWorkload`
- **Storage request events:** `StorageRequestEvent`, `StorageRequestObserver`, `StorageRequestWorkload`, `StorageKeyClass`
- **Shared enums and requests:** `ObjectLockMode`, `ObjectLockRequest`, `RetentionExtensionReport`, `BackupSyncMode`, `GraphServicePool`
- **Graph cost types:** `OperationCost`, `ServicePoolCost`, `GraphServiceLimits`
- **Quarantine:** `QuarantineResult`
- **Errors:** `AtlasError`, `AtlasErrorCode`, `AuthError`, `MailboxNotLicensedError`, `NotFoundError`, `DataKeyMissingError`, `ThrottledError`, `WrongPassphraseError`, `ObjectLockRetainedError`, `StorageError`, `ConfigError`, `UnreadableObjectsError`, `SnapshotChainGapError`, `UnreadableStateError`, `SnapshotNotNewestError`, `StoredObjectConflictError`, `RefusedWriteError`, `OwnerBusyError`, `OwnerLeaseLostError`, `MissingGraphPermissionsError`, `GraphAccessRefusedError`, `GraphAccessRefusalReason`, `GraphUnavailableError`, `ObjectLockVersioningDisabledError`, `ObjectLockUnsupportedError`, `ObjectLockModeRejectedError`, `PreconditionFailedError`
- **SharePoint sites:** `SharePointSiteKind`

## See also

- [CLI commands](/reference/cli)
- [SDK examples](/reference/examples)
- [Storage request events](/reference/storage-request-events)
- [Retries and fail-safes](/operations/reliability)
- [Security](/security)
- [Migrating to v7](/migration/v7)
- [Migrating to v6](/migration/v6)
