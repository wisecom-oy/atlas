---
description: Store Atlas backups with S3 Object Lock so AWS S3 or MinIO refuses to delete or overwrite them until retention ends.
---

# Immutability and Object Lock

With S3 Object Lock, the storage backend refuses to delete or overwrite a backup until its retention period ends. Atlas supports it on AWS S3 and MinIO. In `compliance` mode the protection holds even against an attacker with valid S3 credentials. In `governance` mode, the default, a principal with `s3:BypassGovernanceRetention` can still remove objects.

```bash
# 1. Check that the bucket can enforce the policy
atlas storage-check --lock-mode governance --retention-days 30

# 2. Back up with retention
atlas outlook backup -m user@example.com --retention-days 30 --lock-mode governance
```

| Option | Description |
| --- | --- |
| `--retention-days <n>` | Retain the backup data this run writes for `n` days. Must be a positive integer |
| `--lock-mode <mode>` | `governance` (default) or `compliance`. Requires `--retention-days` |
| `--extend-retention` | Also extend the retention of the stored objects the snapshot reuses. Requires `--retention-days`. See [Extending the retention of reused content](#extending-the-retention-of-reused-content) |

Atlas rejects `--lock-mode` without `--retention-days`, because a mode alone applies no retention and the backup would look immutable without being so.

## What Object Lock protects against

Without Object Lock, backup security rests entirely on the S3 credentials. With it, the storage backend enforces retention for everyone, except a principal with the bypass permission on a `governance` object.

- **Ransomware.** Attackers often delete backups before they encrypt production data. Object Lock blocks that deletion even with valid credentials, unless the object is in `governance` mode and the principal holds `s3:BypassGovernanceRetention`.
- **Insiders.** In `compliance` mode, no administrator can rewrite history during the retention period. In `governance` mode, an administrator with the bypass permission can.

For what each credential can do to locked and unlocked data, see the [Security model](/security#retention-is-stamped-per-object).

## Governance and compliance modes

| Property | `governance` (default) | `compliance` |
| --- | --- | --- |
| Protection | Blocks normal deletes and overwrites | Blocks all deletes and overwrites |
| Override | Principals with `s3:BypassGovernanceRetention` | Nobody, including the root account |
| Typical use | Everyday protection with an emergency override | Regulated data that must be kept |
| Main risk | A compromised admin with the bypass permission | A mistaken long retention cannot be shortened |

::: danger Compliance mode cannot be undone
An object written in compliance mode cannot be deleted by anyone until its retention expires. There is no override and no support path. Start with `governance`, and move to `compliance` only after you have tested your retention periods and understand the cost of a mistake.
:::

## Bucket requirements

Object Lock must be enabled when the bucket is created. Most S3 implementations cannot turn it on later. Buckets Atlas creates itself are created with Object Lock enabled, which also turns on versioning. If the backend rejects that, Atlas creates a plain bucket and warns that `--retention-days` will not work on it.

Run `atlas storage-check` before your first immutable backup. It reports the bucket class:

| Class | Meaning |
| --- | --- |
| `lock-capable` | Versioning and Object Lock enabled. Usable for retention |
| `versioned-only (legacy)` | Versioned without Object Lock. Cannot enforce retention |
| `unversioned (legacy)` | Neither. Cannot enforce retention |
| `missing` | The bucket does not exist. The first backup creates it, except for a [bucket override](/configuration#bucket-override) |

Before a backup with `--retention-days` writes any data, Atlas checks that the bucket exists and is reachable, that versioning is enabled, and that Object Lock is enabled. If a check fails, the backup stops:

| Error | Message | Fix |
| --- | --- | --- |
| `ObjectLockVersioningDisabledError` | `Immutability requested, but bucket versioning is disabled for <bucket>.` | Enable versioning on the bucket |
| `ObjectLockUnsupportedError` | `Immutability requested, but Object Lock is not supported or not enabled for bucket <bucket>.` | Recreate the bucket with Object Lock enabled |
| `ObjectLockModeRejectedError` | `Backend rejected Object Lock mode <mode> for bucket <bucket>.` | The backend does not support the requested mode or headers |

Atlas stops instead of falling back to writes without a lock, so you never learn about the gap only when you need the guarantee.

## How retention is applied

- **The storage backend enforces the lock.** It rejects overwrites and deletes. Atlas never requests a governance bypass, and no S3 client can get past a `compliance` lock.
- **Retention is set per object.** `--retention-days` locks only the backup data that run writes, listed in [What Object Lock covers](#what-object-lock-covers). Atlas never sets or changes a bucket default retention. If `atlas storage-check` reports one, it was left by Atlas before 6.1.0 or set by hand. See [Removing a bucket default retention](/self-hosting/storage#removing-a-bucket-default-retention).
- **Manifests record the policy for audit.** Snapshot manifests and Teams snapshot indexes store `object_lock.requested` (what you asked for) and `object_lock.effective` (the mode and retain-until date applied), and the snapshot summary index repeats the effective half for every workload but Teams. OneDrive and SharePoint record it from 7.3.0, and Contacts, Calendar, and Teams from the release after it; an older manifest or index has no `object_lock` even if its run used `--retention-days`. This metadata records the policy. It does not protect anything; the backend does.
- **Reused content keeps its first retention.** Each unique file or message is stored once. If an object already exists, Atlas skips the upload, with or without Object Lock, so only new content costs storage. A reused object keeps the retention it received on its first write, and a later run does not extend it unless it uses `--extend-retention`.

## Extending the retention of reused content

```bash
atlas outlook backup -m user@example.com --retention-days 90 --extend-retention
```

By default the lock of a new manifest can outlast the lock of the content it references. For data that rarely changes, that is most of the snapshot once the first retention period has passed: the manifest is locked, and the messages or files it names can be deleted.

| | Default | With `--extend-retention` |
| --- | --- | --- |
| Objects the run writes | Locked for the retention period | Locked until the run's date, at least the retention period away |
| Objects the snapshot reuses | Keep the date of their first write | Extended to the same date when theirs is earlier |
| Retain-until date | The retention period from the start of the run | The retention period, rounded up to the next step |
| Date recorded on the manifest | True for what the run wrote | True for everything the snapshot restores |

**The date moves in steps.** Extending every object on every run would cost one request per object per run. The date is therefore rounded up to a multiple of 30 days, or of the retention period when that is shorter. All runs within a step share one date, so an unchanged object is extended once per step. The price is that data stays locked for up to 30 days longer than `--retention-days` says, and never for more than twice the period. In `compliance` mode nobody can remove it earlier.

**Nothing is weakened.** Atlas reads each object's current retention first. A date that is late enough stays as it is, in either mode. A lock in force keeps its mode, so a `governance` object stays `governance` in a `compliance` run. An object whose lock has expired, or that never had one, gets the mode of the run. Atlas never requests a governance bypass.

**What is extended.** Everything a restore of the newest snapshot reads: its manifest and the older manifests it builds on, Teams shards, run version indexes, and the content of every item it holds. A run that finds no changes and writes no snapshot extends the newest existing one. These keep their own dates:

- Content only older snapshots reference, such as deleted messages and files.
- OneDrive and SharePoint file versions recorded by earlier runs. The newest snapshot locks the versions its own run captured.
- Older snapshots the newest one does not build on. In Contacts, Calendar, and Teams every snapshot is complete, so this is each earlier manifest.

**A failure is an error of the run.** The snapshot is saved before the extension starts, so it stays valid. When an object cannot be extended, the backup reports an error and exits with code `2`. A run interrupted before it reaches every object reports the rest as failed. The next run with the option tries again. The output counts the objects extended, those already locked long enough, and those that failed.

**Cost.** Once per step, a run reads the retention of every object the newest snapshot references with `GetObjectRetention`, and extends it with `PutObjectRetention`, which AWS bills as a PUT request. For a mailbox or drive with 100,000 objects that is 100,000 requests of each kind per 30 days. Against a local MinIO, a backup that extended 100,000 objects took about a minute, with 32 objects at a time. Network latency adds to that. Runs in between look only at the manifests and at new content. The credentials need `s3:GetObjectRetention` and `s3:PutObjectRetention`.

**Deletion.** Extended objects stay until the new date. A prune, delete, or erasure in the meantime reports them as retained, see [Deleting data under Object Lock](#deleting-data-under-object-lock).

## What Object Lock covers

A run with `--retention-days` locks the objects a restore needs. It writes the state that only steers the next run without a lock.

| Object | Locked | Why |
| --- | --- | --- |
| Content: messages, attachments, files and file versions, contacts, events, Teams message blobs and hosted content | Yes | The backup data itself |
| Snapshot manifests, Teams snapshot indexes and channel shards | Yes | A snapshot cannot be restored without them |
| OneDrive and SharePoint run version indexes | Yes | Written once per run. They hold the version history `versions` and verification read |
| Delta cursors, in every workload | No | Replaced by every run |
| Teams read checkpoints | No | Rewritten after every page and deleted when the channel's read finishes |
| Snapshot summary indexes | No | Replaced by every run, and rebuilt from the manifests when missing or damaged |
| Outlook snapshot ID sets | No | Derived from the manifest, which is locked, and rebuilt from it when missing or damaged |
| Outlook `latest.json` and snapshot pointers | No | Shortcuts. A read that finds one missing or damaged lists the manifests instead |
| Retention records | No | Note the date up to which `--extend-retention` has locked a snapshot. Replaced when it changes |
| Owner and tenant leases | No | Rewritten every 5 minutes while held and deleted when the operation ends |
| Erasure records | No | Removed once the snapshots they name are gone |
| Staging uploads of files of 64 MiB and larger | No | Copied to their locked content key, then deleted |

A lock on an object Atlas replaces every run protects nothing. Object Lock never stops a new version from becoming current, and a delete without a version ID only adds a delete marker, so a credential that could replace or hide the state could do so while it was locked. All the lock did was keep each replaced version until its retain-until date, out of reach of the noncurrent-version rule. Backing up hourly with 365-day retention kept 8,760 locked versions of every cursor, and a drive cursor grows with the number of files in the drive. Earlier versions of Atlas locked the delta cursors and summary indexes of every workload except Outlook this way. Versions already locked keep their retain-until date.

Removing state costs work, not data:

| State removed or damaged | Effect |
| --- | --- |
| Delta cursor deleted | The next run reads the owner in full, or for Outlook resumes from the checkpoints in the latest manifest. Content already stored deduplicates |
| Delta cursor damaged or replaced with another owner's | The run stops before it writes. Recover with `--full` or by deleting the cursor, see [Troubleshooting](/troubleshooting#delta-cursor-or-identity-registry-cannot-be-read) |
| Older cursor version restored | The run fetches the changes since that version again |
| Summary index or pointer deleted or damaged | Reads list and decrypt the manifests instead. The next backup writes it again |
| Retention record deleted or damaged | The next run with `--extend-retention` looks at every object the snapshot references |
| Erasure record damaged | Every backup of the owner reads in full until the record is removed |
| Erasure record deleted | The next backup can resume from a snapshot the deletion left behind. Run one `--full` for the owner |

Cursors, checkpoints, summary indexes, pointers, and retention records are encrypted with the tenant key and bound to their key, so write access to the bucket cannot forge one. Leases and erasure records are plaintext, see [Owner leases](/operations/storage-layout#owner-leases) and [Erasure records](/operations/storage-layout#erasure-records). A forged erasure record costs a full read and loses no data.

## Deleting data under Object Lock

Object Lock stops deletion during the retention window. It does not delete anything afterwards. Atlas deletes data only in bulk, through `atlas outlook delete`, `atlas teams delete`, the OneDrive and SharePoint delete commands, or `atlas delete --purge`. It never removes a single data object that a manifest still references.

These commands remove objects in a fixed order:

1. **Manifests first.** This removes the index that points to data.
2. **Data objects second.** These are the encrypted messages and files.

A purge deletes every workload's manifest prefix before it lists the rest of the bucket. If deletion stops between the two steps, the leftover data objects are orphans. They are harmless and can be removed later. The reverse order would leave manifests pointing at missing data. `atlas outlook delete --mailbox` removes the mailbox's snapshot pointers before the manifests, because only the manifests tell a repeated delete which pointers belong to the mailbox. `atlas teams delete` removes the channel cursors first, then the snapshot indexes, then the channel shards, then the message and image blobs.

A backup taken after such a deletion does not build on what the lock kept. It reads the owner in full, see [After deleting an owner](/operations/delta-sync#after-an-owner-delete).

While retention is active, a delete removes what it can and reports what it kept:

```
Retained and not deleted: <n> object(s), <n> manifest(s)
```

The command then exits with code `1` to signal that deletion is incomplete. Treat a purge in an immutable bucket as "delete everything possible and list the leftovers", not as immediate destruction. For how retained and failed deletes are told apart, see [Erasure](/security#erasure).

::: danger Retention also blocks erasure
Data under retention stays in the bucket, and readable with the tenant key, until its retain-until date passes, even after an erasure request. Plan erasure timelines around the longest retention period in use.
:::

## Lifecycle rules

Atlas requests these lifecycle rules when it creates a bucket:

| Rule | Purpose |
| --- | --- |
| `atlas-housekeeping` | Removes orphaned delete markers (`ExpiredObjectDeleteMarker`). On AWS S3 it also aborts incomplete multipart uploads after 7 days (`AbortIncompleteMultipartUpload`) |
| `atlas-expire-noncurrent-versions` | Removes noncurrent object versions 30 days after they are replaced |
| `atlas-state-versions-*` | Removes noncurrent versions of leases, delta cursors, Teams checkpoints, Outlook latest pointers, and snapshot summaries 1 day after they are replaced. One rule per prefix, listed in [Lifecycle rules](/self-hosting/storage#lifecycle-rules) |

A lifecycle rule never shortens Object Lock. A locked version stays until its lock expires, whatever the rule says. Every key the one-day rules cover is written without retention, even with `--retention-days`, so the rules apply to all of it. See [What Object Lock covers](#what-object-lock-covers). A cursor or summary version an earlier release locked keeps its retain-until date and is removed after it.

The one-day window narrows what an attacker who can overwrite objects leaves you to recover from noncurrent versions, but only for state Atlas can rebuild: a lost cursor costs one full sync, and pointers and summaries are rebuilt from the manifests. Manifests, content, and `_meta/dek.enc` keep the 30-day window, and Object Lock is what protects them against deletion.

MinIO cleans up incomplete uploads on its own schedule. See [Storage](/self-hosting/storage#bucket-provisioning-and-object-lock). The rules are best effort. If the backend does not support lifecycle configuration, Atlas continues without them. Atlas changes the rules of an existing bucket only when you run `atlas storage-check --apply-lifecycle`, which adds the missing Atlas rules, resets broken state-key rules, and keeps every other rule. See [Applying the rules to an existing bucket](/self-hosting/storage#applying-the-rules-to-an-existing-bucket).

## Operational checklist

- Start with `governance`. `compliance` is stronger, but it cannot be reversed.
- Run `atlas storage-check` before each immutable backup campaign.
- After each delete attempt, check the retained object counts to understand your retention exposure.

## See also

- [Storage layout](/operations/storage-layout): which objects the lock protects
- [Replicas](/operations/replication): Object Lock on a replica bucket is configured on the replica
- [Storage setup](/self-hosting/storage): creating buckets with Object Lock enabled
- [Security model](/security): encryption, erasure, and what each credential allows
