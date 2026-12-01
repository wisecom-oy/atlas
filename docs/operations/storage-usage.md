---
description: Measure how many bytes an Atlas tenant bucket holds with atlas stats storage, including object versions, delete markers, and incomplete uploads.
---

# Storage usage

`atlas stats storage` reports how many bytes the tenant bucket physically holds, which is what your provider bills. It counts every version kept by versioning or Object Lock, delete markers, staging objects, and incomplete multipart uploads. It works on any S3-compatible backend, because it reads the bucket listing rather than provider metrics.

```bash
atlas stats storage                                    # totals and per-workload breakdown
atlas stats storage --by owner --top 10                # the ten owners and sites holding the most bytes
ATLAS_S3_ENDPOINT=https://replica.example.com atlas stats storage   # a replica
```

The SDK returns the same report from [`getStorageUsage()`](/reference/sdk#storage-usage).

| Option | Description |
| --- | --- |
| `--by <breakdown>` | `workload` (default) or `owner` |
| `--top <n>` | Rows to show for `--by owner`. Default `20` |
| `--json` | Print the report as JSON. Includes `complete`, `continuation_token`, `versions_visible`, and `measured_at` |
| `--max-requests <n>` | Stop after `n` S3 requests and print a continuation token |
| `--continue <token>` | Resume a run from its continuation token |

## Logical and physical sizes

Atlas reports two sizes that answer different questions:

| Size | Where | Measures |
| --- | --- | --- |
| Logical | `atlas stats`, `total_size_bytes` in mailbox, drive, and site statistics, and snapshot summaries | The items as Microsoft 365 reports them, summed across every snapshot |
| Physical | `atlas stats storage`, `getStorageUsage()` | What the bucket holds, including retained versions and incomplete uploads. This is what a provider bills |

Physical size is usually below logical size, because each unique file or message is stored once and serves every snapshot that references it. Some things push it up:

- base64 encoding in MIME adds about 33% to attachments
- each object carries encryption overhead
- noncurrent versions stay until they expire
- legacy index objects and staging leftovers take space that no snapshot references

A complete report includes `logical_bytes_referenced`, so you can compare the two figures in one place, and `logical_bytes_by_workload` splits it across every workload. A workload without backups reports `0`. Computing it uses the snapshot summaries and reads manifests or Teams indexes when a row is missing or unusable. This needs the tenant's data key. A bucket with no backups, or a copy without the key, returns the physical report only.

How each workload's logical figure is counted follows how its snapshots are written:

| Workload | Logical bytes | Why |
| --- | --- | --- |
| Outlook, OneDrive, SharePoint | Sum of every snapshot's size | Each manifest holds one run's changes, so every snapshot adds data no other snapshot counts |
| Contacts, Calendar, Teams | Size of each mailbox's or team's newest snapshot | Each snapshot holds the whole mailbox or team, so summing them would count unchanged items once per backup |

For Contacts and Calendar the newest snapshot leaves out items deleted before it was taken, which older snapshots still hold until a [prune](/operations/retention) removes them. A Teams snapshot keeps deleted messages, so its newest snapshot covers every message the team's backups hold. Atlas 7.3.0 and earlier summed every Teams snapshot, so a team that never changed seemed to grow with each backup, and left Contacts and Calendar out.

## Categories

| Category | Counts |
| --- | --- |
| `current` | The latest version of each live object |
| `noncurrent` | Older versions kept by versioning or Object Lock. Buckets created by Atlas expire them after 30 days. Retention can keep them longer |
| `delete_markers` | Delete markers. They hold no bytes. Atlas's lifecycle rules remove them once nothing remains behind them |
| `staging` | Objects under `onedrive/staging/`, `sharepoint/staging/`, and `teams/staging/`. Already included in `current` or `noncurrent`. Zero when no backup is running. See [What the staging prefix costs](#what-the-staging-prefix-costs) |
| `incomplete_uploads` | Multipart uploads that were never completed or aborted, and the bytes their parts hold. Not in `current`, but most providers bill for them |

`stored_bytes` is `current` + `noncurrent` + `incomplete_uploads`.

The workload breakdown follows the [storage layout](/operations/storage-layout): `outlook` (`data/`, `attachments/`, `manifests/`), `onedrive`, `sharepoint`, `teams`, `meta` (`_meta/`), and `other` (any path outside the layout). The rows add up to the totals. With `--by owner`, each row is one mailbox, OneDrive owner, SharePoint site, or Teams team, identified by the opaque ID in its path.

## What the staging prefix costs

OneDrive and SharePoint files of 64 MiB and larger are streamed to an object under `staging/`, copied inside the backend to their final key under `data/`, and then removed. From the end of the upload to the end of the copy the file is stored twice. Once no backup is running, `staging` reads zero.

Every bucket Atlas creates is versioned. In a versioned bucket a delete by key only adds a delete marker, and the object stays billable as a noncurrent version. Atlas therefore deletes the staging object by the version ID that `CompleteMultipartUpload` returned, which removes the data. Staging uploads carry no Object Lock retention, so the backend allows that delete, also on a run with `--retention-days`.

Staging bytes that stay have one of these causes:

| Cause | What stays | Cleared by |
| --- | --- | --- |
| A backup made with Atlas 7.0.1 or earlier | A noncurrent copy of every file of 64 MiB or larger the run stored, which doubles their stored size | The 30-day noncurrent version rule |
| A run that stopped between the upload and the copy | One current staging object | The next backup of that owner or site, once the object is 24 hours old. In a versioned bucket that removal leaves a noncurrent version for the 30-day rule |
| A bucket default retention | A locked noncurrent copy of every large file. Atlas logs a warning for each one | The retain-until date, then the 30-day rule. [Remove the default](/self-hosting/storage#removing-a-bucket-default-retention) to stop new copies |
| A backend that returns no version ID when a multipart upload completes | A noncurrent copy of every large file | The 30-day noncurrent version rule |
| A bucket Atlas created whose lifecycle request failed | Every noncurrent staging copy, with no expiry | Nothing until you add the rule. Confirm `atlas-expire-noncurrent-versions` is present before you wait 30 days |

"The 30-day noncurrent version rule" in this table is `atlas-expire-noncurrent-versions`. Atlas sends it once, when it creates the bucket. If the backend refuses it, the run logs `Could not configure lifecycle rules on bucket` and continues, and no later run retries it. A bucket Atlas did not create never gets the rule. In both cases nothing expires these copies until you add a [noncurrent version expiry](/operations/immutability#lifecycle-rules) yourself.

## Request cost

The report lists every object, so it is exact. Listing costs requests:

- One `ListObjectVersions` request per 1,000 versions.
- One `ListMultipartUploads` request per 100 incomplete uploads.
- One or more `ListParts` requests per incomplete upload, at 1,000 parts per request.

A tenant with two million stored versions needs about 2,000 list requests per run. Providers such as AWS bill list requests at the PUT rate, so weigh that count against how often you schedule the report. The `list_requests` field in the output gives the exact count for each run.

Atlas discovers the owner prefixes below the workload directories and lists up to four independent prefixes at a time. Prefix discovery adds requests, and a large individual owner's prefix still uses one sequential listing. Memory grows with the number of queued prefixes and, with `--by owner`, the number of owner and site rows. Each listing worker holds one page at a time.

## Split a long run

For large buckets, cap the requests per run and resume:

```bash
atlas stats storage --max-requests 1000 --json > part1.json
atlas stats storage --max-requests 1000 --continue "$(jq -r .continuation_token part1.json)"
```

`--max-requests` counts every request, including the one that sizes an incomplete upload, so a run never exceeds the limit. Resuming continues from the last counted position, and each object is counted once. If the bucket changes between runs, objects written or deleted after the resume position can make the final totals differ from a single uninterrupted run.

If a request fails after the SDK's own retries, such as a `503 SlowDown` or a dropped connection, the run stops and keeps its progress. The CLI prints the continuation token to stderr. In the SDK, `getStorageUsageToken(err)` returns it. Resuming repeats only the failed page.

::: warning Continuation tokens are sensitive
A token is valid only for the tenant, the S3 endpoint, region, and bucket, and the breakdown it was issued for. Resume with the same storage settings. It is base64url-encoded JSON, not encrypted. It contains the tenant ID, the counts so far, and a listing position that embeds a mailbox, owner, or site ID. Treat it like the report itself, and keep it out of shared logs and tickets.
:::

## Permissions

| S3 action | Used for |
| --- | --- |
| `s3:ListBucket` | Live objects |
| `s3:ListBucketVersions` | Noncurrent versions and delete markers. Without it, the report counts live objects only and sets `versions_visible: false` |
| `s3:ListBucketMultipartUploads` | Incomplete uploads. Without it, the report sets `incomplete_uploads_visible: false` rather than reporting zero |
| `s3:ListMultipartUploadParts` | Sizing each incomplete upload. Without it, uploads are counted but their bytes are not, and `incomplete_uploads_visible` is `false` |
| `s3:GetObject` | `_meta/dek.enc` and manifests, needed only for `logical_bytes_referenced` |

The report never writes objects, creates a bucket, or generates key material. A monitoring principal with the read-only actions in [Security](/security#s3-permissions-by-command-class), plus the version and multipart list actions, can run it. Against an endpoint where the bucket does not exist, the report fails rather than create it.

## See also

- [Storage layout](/operations/storage-layout): which prefixes each workload uses
- [Immutability](/operations/immutability): retention, which keeps noncurrent versions longer
- [Replicas](/operations/replication): pointing Atlas at a replica
