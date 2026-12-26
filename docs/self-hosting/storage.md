---
description: Set up the S3-compatible bucket that holds your Atlas backups, from disks and SeaweedFS in Docker to credentials, TLS, Object Lock, and the data key.
---

# Storage setup

Atlas writes backups to any S3-compatible object store. This page sets up a single-node SeaweedFS deployment in Docker and checks that the bucket is safe to hold the archive. The bucket's redundancy, credentials, and settings decide how well your backups survive hardware failure, mistakes, and attackers.

Set up storage in this order:

1. [Choose a storage backend](#choose-a-storage-backend).
2. [Prepare the disk](#prepare-the-disk) with redundancy and a suitable filesystem.
3. [Run SeaweedFS in Docker](#run-seaweedfs-in-docker).
4. [Secure access](#credentials-and-access): credentials, network exposure, and TLS.
5. [Check the tenant bucket](#bucket-provisioning-and-object-lock) after the first backup.
6. [Protect the tenant data key](#protecting-the-tenant-data-key).

## Choose a storage backend

Any S3-compatible store works if it meets two requirements:

| Requirement | Why it matters |
| --- | --- |
| Object Lock, enabled when the bucket is created | Needed for immutable backups with `--retention-days`. Most backends, MinIO included, cannot add it to an existing bucket. See [Immutability](/operations/immutability). |
| Conditional writes (`If-None-Match`, `If-Match`) enforced | Keeps two runs from overwriting each other's state. Atlas refuses to write to a bucket whose backend does not enforce them, unless you [opt in to an exclusion of your own](#backends-without-conditional-writes). See [Conditional writes](#conditional-writes). |

`atlas storage-check` tests both. Run it against a new backend before you rely on it.

Some providers bill each object at a minimum size even when it is smaller. Atlas keeps the object count low where it can: a OneDrive or SharePoint backup writes one version index object per owner or site per run, not one per file, and a run that stores nothing writes no index. Each backed-up file is still its own object, so many small files cost more on a provider with a high minimum.

| Provider | Minimum billable object size | Note |
| --- | --- | --- |
| Hetzner Object Storage | 64 KB | API calls are free, so fewer larger objects cost nothing ([pricing](https://www.hetzner.com/storage/object-storage/)) |
| Wasabi | 4 KB | Plus a 90-day minimum storage duration ([pricing FAQ](https://wasabi.com/pricing/faq)) |
| AWS S3 Standard | None | |
| AWS S3 Standard-IA / One Zone-IA / Glacier Instant Retrieval | 128 KB | Plus a 30 or 90-day minimum duration ([storage classes](https://docs.aws.amazon.com/AmazonS3/latest/userguide/storage-class-intro.html)) |
| AWS S3 Glacier Flexible Retrieval / Deep Archive | No floor, about 40 KB metadata per object | Billed partly at the Standard rate ([S3 pricing](https://aws.amazon.com/s3/pricing/)) |
| Cloudflare R2 | None documented | Billed per GB-month; Infrequent Access has a 30-day minimum ([pricing](https://developers.cloudflare.com/r2/pricing/)) |
| Scaleway | None documented | Recommends objects above 1 MB for Glacier tiers ([FAQ](https://www.scaleway.com/en/docs/object-storage/faq/)) |
| Backblaze B2 | None documented | Some services round up to 128 KB ([cost comparison](https://www.backblaze.com/cloud-storage/pricing)) |
| SeaweedFS or MinIO self-hosted | None | The filesystem block size still applies |

### Supported backends and limits

Atlas uses versioned buckets, including for frequently rewritten leases. Check the largest file, expected object and version counts, and write rate before choosing a service.

| Hosted provider | Limits that affect Atlas |
| --- | --- |
| Hetzner | Up to 50 million objects, 100 TB and 750 requests/s per bucket. Versioned buckets lack conditional PUT and DELETE. See [Hetzner limits](https://docs.hetzner.com/storage/object-storage/overview/) and [writer exclusion](#backends-without-conditional-writes). |
| Scaleway | 1,000 versions per key and 1,000 parts per multipart upload. See [Scaleway FAQ](https://www.scaleway.com/en/docs/object-storage/faq/) and [Atlas part sizes](#upload-part-size). |
| Exoscale | Default limit of 1,000 versions per key and a 128 KB minimum billed size. Exoscale documents lifecycle expiration, including by noncurrent age. Check the actions on the actual bucket with `atlas storage-check`. [Limits](https://community.exoscale.com/product/storage/object-storage/service-boundaries/limits-and-quotas/) · [Lifecycle support](https://community.exoscale.com/product/storage/object-storage/how-to/bucketlifecycle/) |
| OVHcloud | 100,000 versions per key. The per-bucket soft limits are 300 PUT/s and 900 GET/s. [Technical limitations](https://github.com/ovh/docs/blob/develop/pages/storage_and_backup/object_storage/s3_limitations/guide.en-gb.md) |
| Backblaze B2 | New accounts start at 500 upload/download requests/s across buckets. Clients have reported HTTP 501 on create-only writes. [Rate limits](https://www.backblaze.com/docs/en/cloud-storage-rate-limits) · [Conditional-write report](https://github.com/ClickHouse/ClickHouse/issues/127483) |
| Cloudflare R2 | Lacks S3 bucket versioning and S3 Object Lock. Its bucket-lock feature has a different API. [S3 API compatibility](https://developers.cloudflare.com/r2/api/s3/api/) |
| UpCloud | Lacks Object Lock. Conditional writes apply to `PutObject` only. Atlas uses them there, and sends ordinary `CopyObject` and `CompleteMultipartUpload` requests. [S3 compatibility](https://upcloud.com/docs/products/managed-object-storage/s3-standard-compatibility/) |

For self-hosting, SeaweedFS 4.55 passed conditional writes, retention, lifecycle, multipart copy and deletion by version. Community MinIO passed conditional writes but is archived. RustFS 1.0.6 passed conditional writes but reset connections under load and refused deletes when full. Versity 1.11.0 enforced conditional writes but lacked lifecycle configuration. Garage 2.1.0 lacks versioning and Object Lock and ignored write conditions. CloudServer 9.1.0 and Ceph RGW 18.2.4 also failed the conditional-write race. See the [per-operation results](#backend-compatibility) and [full-storage behaviour by backend](/troubleshooting#storage-full-or-over-quota).

::: details Object layout and billable sizes
A drive with 20,000 files carries roughly 8 MB of version index data. Stored as one object per file, a 64 KB minimum would bill those 8 MB as about 1.28 GB per month. Stored as one object per run, the minimum applies once.

- OneDrive: `onedrive/index/<owner_id>/runs/<snapshot_id>.json`
- SharePoint: `sharepoint/index/<site_id>/runs/<snapshot_id>.json`

Buckets written by earlier versions keep per-file index objects under `.../index/<id>/files/<file_id>.json`. They stay readable, and history reads merge them with the per-run objects, until you purge them. File content is one object per file, named by a keyed hash of the content (`onedrive/data/<owner_id>/<content_name>`). Atlas does not pack several files into one object, because Object Lock applies to a whole object and would lock every file in a pack together. The full layout is in [Storage layout](/operations/storage-layout).
:::

## Prepare the disk

### Redundancy

A single drive is acceptable only for a home lab or personal testing. One drive failure loses every backup on it. Do not use a single drive in a professional or business environment.

| RAID level | Minimum drives | Behaviour | Usable capacity | Suited to |
| --- | --- | --- | --- | --- |
| **RAID 1** (mirror) | 2 | Every write goes to both drives. Either drive can fail. | 50% of total | Small deployments (up to about 10 mailboxes) |
| **RAID 5** (distributed parity) | 3 | Data and one parity block per stripe. One drive can fail. | (N-1)/N of total | Medium deployments |
| **RAID 6** (double parity) | 4 | Two parity blocks per stripe. Any two drives can fail. | (N-2)/N of total | Large deployments with low downtime tolerance |

RAID 1 is the practical minimum for most deployments. Linux `mdadm` or a hardware controller can build it.

::: warning RAID is not a backup of the backup
Redundant storage protects against hardware failure. It does not protect against deletion, ransomware, or corruption that reaches every mirror. Pair it with a second copy in another location, as described in [Replica setup](/self-hosting/replication).
:::

To build a RAID 1 mirror from two drives and prepare it for the storage container:

1. Create the mirror:

   ```bash
   sudo mdadm --create /dev/md0 --level=1 --raid-devices=2 /dev/sdb /dev/sdc
   ```

2. Format and mount it:

   ```bash
   sudo mkfs.xfs /dev/md0
   sudo mkdir -p /mnt/atlas-raid
   sudo mount /dev/md0 /mnt/atlas-raid
   ```

3. Persist the mount and the array definition:

   ```bash
   echo '/dev/md0 /mnt/atlas-raid xfs defaults 0 0' | sudo tee -a /etc/fstab
   sudo mdadm --detail --scan | sudo tee -a /etc/mdadm/mdadm.conf
   ```

4. Create a dedicated directory and [mount it at `/data`](#bind-mount-to-external-storage).

   ```bash
   sudo install -d -m 0700 /mnt/atlas-raid/atlas-data
   ```

### Filesystem

Use a local ext4 or XFS filesystem for the volume files and filer metadata.

## Run SeaweedFS in Docker

For a new deployment, run these commands from the repository root. If you already have MinIO data, follow [Keep an existing MinIO archive](#minio-on-docker) first.

```bash
cd docker
umask 077
cp .env.example .env
openssl rand -hex 32    # enter the result as SEAWEEDFS_SECRET_KEY in .env
docker compose up -d --wait
```

The bundle pins [SeaweedFS 4.55](https://github.com/seaweedfs/seaweedfs/releases/tag/4.55) by image digest. This release includes the upstream fixes for conditional [multipart completion](https://github.com/seaweedfs/seaweedfs/pull/12209), [versioned deletion](https://github.com/seaweedfs/seaweedfs/pull/12624) and [fallback writes](https://github.com/seaweedfs/seaweedfs/pull/12846). It publishes only the S3 endpoint, at `http://127.0.0.1:9000`. Set Atlas's S3 endpoint there and configure its access and secret keys. The first backup provisions the tenant bucket with versioning, Object Lock and lifecycle rules. Run `atlas storage-check` afterwards. Expect `Conditional writes: supported`, `Lifecycle rules: Atlas actions present` and `Status: ready`.

The `mini` process runs the master, volume server, filer, S3 gateway and maintenance worker together. The lifecycle worker runs daily. A single-node test with a backdated noncurrent version and a shorter scheduler interval expired the old version and preserved the current one. Large version chains still cost time to list: 30,000 versions of one key took about five seconds in the [backend measurements](https://github.com/wisecom-oy/atlas/issues/928).

The master checks volumes for vacuum every five minutes. Physical reclamation follows compaction once a volume crosses the garbage threshold (30% by default). Keep free disk space for compaction. A full volume can return generic HTTP 500 even when deletes succeed. See [storage full or over quota](/troubleshooting#storage-full-or-over-quota).

### Store data on your own disk {#bind-mount-to-external-storage}

Compose persists all components under `/data` in the named volume `seaweedfs_data`. To place a **new** deployment on your redundant disk, set `SEAWEEDFS_DATA_DIR=/mnt/atlas-raid/atlas-data` in `docker/.env` before the first start. Changing this setting on an existing deployment selects a different store. Preserve the original volume and migrate its contents with the service stopped.

## Keep an existing MinIO archive {#minio-on-docker}

The community MinIO repository is archived and receives no upstream security fixes. The alternative Compose file preserves the original service, pinned source build, credentials, ports and `minio_data` volume. From the same `docker/` directory, keep your original `.env`, Compose project name and any bind-mount overrides. Select the MinIO file for each Compose command:

```bash
cd docker
docker compose -f docker-compose.minio.yml up -d --wait
```

For a fresh legacy lab, use `docker/minio.env.example` as the environment template and set `MINIO_ROOT_PASSWORD`. The first start builds MinIO and its `mc` client from [the archived source](https://github.com/minio/minio). The S3 API defaults to port 9000 and the console to 9001.

You can continue reading and writing the existing archive in MinIO. To move future backups to SeaweedFS while retaining historical versions and retention, keep MinIO as a separate archive. Start SeaweedFS in a distinct Compose project with its own environment file, volume and unused host port. Stop scheduled writers, save the old Atlas connection settings and passphrase, then configure the new endpoint and credentials and run a fresh full backup. Check `atlas storage-check` and verify a new snapshot before resuming the schedule. Use the original endpoint, credentials, tenant ID and passphrase to access historical snapshots. Keep the old bucket through all required retention periods. An ordinary `mc mirror` or `rclone copy` transfers current objects only and cannot reproduce original version IDs, delete markers, retention or legal holds. See [replica setup](/self-hosting/replication).

## Secure access {#credentials-and-access}

Compose requires both `SEAWEEDFS_ACCESS_KEY` and `SEAWEEDFS_SECRET_KEY` for administrator access. Keep `docker/.env` readable only by its owner. For routine backups, issue a separate key scoped to the tenant buckets and configure Atlas with `ATLAS_S3_ACCESS_KEY` and `ATLAS_S3_SECRET_KEY`. See [S3 permissions by command class](/security#s3-permissions-by-command-class).

### Network exposure

The default `SEAWEEDFS_BIND_ADDRESS=127.0.0.1` restricts the published port to the Docker host. `SEAWEEDFS_API_PORT` changes the host port. Keep the private Compose network restricted to trusted services because it also carries filer and volume traffic.

### TLS for network-reachable deployments

When Atlas runs on another host, terminate TLS at a reverse proxy in front of the loopback S3 port and configure Atlas with its HTTPS endpoint. Preserve the signed host, path and query in the proxy. Plain HTTP exposes object paths and allows a network intermediary to forge responses. Docker's published ports can bypass host firewall rules, so keep the backend on loopback behind the proxy.

## Check the tenant bucket {#bucket-provisioning-and-object-lock}

```bash
atlas storage-check -t <tenant-id>
```

Atlas creates each tenant's bucket on the first backup, named `atlas-{tenant_id}`. It creates the bucket **lock-capable** (`ObjectLockEnabledForBucket: true`), which also enables versioning. A lock-capable bucket with no retention behaves like a normal versioned bucket. Immutability starts only when a backup command receives `--retention-days`.

`atlas storage-check` reports the bucket class:

| Bucket class | Meaning | What to do |
| --- | --- | --- |
| `lock-capable` | Supports `--retention-days` immutability | Nothing |
| `versioned-only (legacy)` | Created by Atlas before 2.1.0, with versioning but without Object Lock | [Migrate it](#migrating-a-legacy-bucket) if you need immutability |
| `unversioned (legacy)` | Created before versioning was enabled, or on a backend without Object Lock | [Migrate it](#migrating-a-legacy-bucket) if you need immutability |
| `missing` | The bucket does not exist | Run a first backup, which creates it. Create a [bucket override](/configuration#bucket-override) yourself |

It also probes conditional writes, reports the writer-exclusion mode in effect, and reports any bucket default retention. It exits `1` and prints `not-ready` unless the bucket is reachable, versioned, lock-capable, supports the requested lock mode, and enforces conditional writes. In an [opt-in mode](#backends-without-conditional-writes) the conditional-write result is reported but does not make the bucket `not-ready`.

::: warning Object Lock is set when the bucket is created
MinIO cannot enable Object Lock on an existing bucket, and Atlas never enables it on one. On a bucket without Object Lock, a backup with `--retention-days` fails with `ObjectLockUnsupportedError` instead of appearing immutable. Backups without retention keep working.
:::

Backends that do not implement `ObjectLockEnabledForBucket` (`NotImplemented`), or that reject it with an error naming Object Lock, get a plain bucket and a warning. Immutability does not work there: `storage-check` reports `unversioned (legacy)`, and a backup with `--retention-days` fails before writing anything. Any other creation error, such as `InvalidArgument` without Object Lock wording, aborts bucket creation rather than leaving an unlocked bucket behind.

### Lifecycle rules

Atlas requests these lifecycle rules when it creates a bucket:

| Rule | Prefix | Action | Effect |
| --- | --- | --- | --- |
| `atlas-housekeeping` | whole bucket | `AbortIncompleteMultipartUpload` | AWS S3 aborts incomplete uploads after 7 days |
| `atlas-housekeeping` | whole bucket | `ExpiredObjectDeleteMarker` | Removes orphaned delete markers |
| `atlas-expire-noncurrent-versions` | whole bucket | `NoncurrentVersionExpiration` | Expires noncurrent versions after 30 days |
| `atlas-state-versions-*` | one state-key prefix each, listed below | `NoncurrentVersionExpiration` | Expires noncurrent versions after 1 day |

The one-day rules cover the objects Atlas rewrites on every run or every few minutes: owner and tenant leases, delta cursors, Teams read checkpoints, Outlook latest pointers, and snapshot summaries.

| Rule ID | Prefix |
| --- | --- |
| `atlas-state-versions-outlook-leases` | `_meta/outlook-leases/` |
| `atlas-state-versions-outlook-cursors` | `_meta/outlook-cursors/` |
| `atlas-state-versions-outlook-owners` | `_meta/outlook-manifests/owners/` |
| `atlas-state-versions-tenant-lease` | `_meta/tenant-lease.json` |
| `atlas-state-versions-onedrive` | `onedrive/_meta/` |
| `atlas-state-versions-sharepoint` | `sharepoint/_meta/` |
| `atlas-state-versions-contacts` | `contacts/_meta/` |
| `atlas-state-versions-calendar` | `calendar/_meta/` |
| `atlas-state-versions-teams` | `teams/_meta/` |

The rules overlap on purpose. On AWS S3 and MinIO every enabled rule that matches a noncurrent version can expire it, so the shorter window wins: one day under these prefixes, 30 days everywhere else. No rule covers `_meta/` as a whole, so `_meta/dek.enc`, the [wrapped data key](#protecting-the-tenant-data-key), keeps its old versions for 30 days as a recovery path after a key re-wrap. Both providers round expiry up to the next midnight UTC and process it in the background, so a one-day noncurrent version typically lives one to two days.

MinIO drops `AbortIncompleteMultipartUpload` from the lifecycle configuration. Its server-wide cleanup checks every 6 hours for incomplete multipart uploads older than 24 hours by default. Configure those intervals with `MINIO_API_STALE_UPLOADS_CLEANUP_INTERVAL` and `MINIO_API_STALE_UPLOADS_EXPIRY`. [MinIO server settings](https://github.com/minio/minio/blob/RELEASE.2025-06-13T11-33-47Z/docs/config/README.md#api)

A backend that refuses the full set gets the two whole-bucket rules only, and Atlas logs a warning. A backend that stores a one-day rule without its prefix would expire every noncurrent version after one day, `_meta/dek.enc` included, so Atlas reads the rules back after writing them and falls back to the two whole-bucket rules when a prefix is missing or the read fails.

Atlas never reads noncurrent versions. Its own version history is stored as separate objects, so the expiry removes only superseded sync checkpoints, indexes, [owner leases](#owner-leases-and-conditional-writes), and the [staging copies](/operations/storage-usage#what-the-staging-prefix-costs) that Atlas 7.0.1 and earlier left behind. A version under [Object Lock](/operations/immutability) stays until its lock expires, whatever the rule says.

::: warning Do not expire current objects by age
A rule with `Expiration` days on current versions deletes manifests that newer Outlook, OneDrive, and SharePoint snapshots are built on, and content they still reference. Atlas then refuses to restore those snapshots, see [An older snapshot is missing](/troubleshooting#an-older-snapshot-is-missing). Use [`atlas prune`](/operations/retention) to remove old snapshots.
:::

### Version caps of hosted providers

Some S3 providers limit how many versions one object key may hold. Without the one-day rules, an owner lease rewritten through a long or frequent backup reaches these caps within days, and every later backup of that owner fails to take its lease.

| Provider | Limit per object key | What happens at the limit |
| --- | --- | --- |
| Scaleway, Exoscale | 1,000 versions | Writes to the key fail |
| OVHcloud | 100,000 versions | `403 MaxVersionsReached` |
| AWS S3 | No cap. AWS recommends fewer than 100,000 | Millions of versions cause `503` responses for the bucket |
| MinIO | No cap | Writes to the key slow down: about 23 ms per `PUT` at 10,000 versions and 53 ms at 20,000 |

A lease held for one hour leaves at most 14 versions: the acquire, 12 renewals, and the release. With the one-day rule, an owner whose operations run around the clock stays below about 1,000 versions per lease key even when expiry runs two days late.

### Applying the rules to an existing bucket

```bash
atlas storage-check --apply-lifecycle
```

Atlas changes the lifecycle configuration of a bucket only when it creates the bucket. A bucket created by an earlier release, or opened with a [bucket override](/configuration#bucket-override), keeps whatever it has until you run the command above. `atlas storage-check` lists each missing rule under `Lifecycle rules`.

| Step | What Atlas does |
| --- | --- |
| Read | Reads the current configuration. If it cannot, it writes nothing and the command exits `1` |
| Merge | Adds each Atlas rule whose ID the bucket does not have, and resets each `atlas-state-versions-*` rule that is disabled, has no expiry, or filters on another prefix. Every other rule stays as it is, in its order, including `atlas-housekeeping` or `atlas-expire-noncurrent-versions` if you edited or disabled it |
| Write | Writes the merged configuration in one `PutBucketLifecycleConfiguration`, which replaces the stored one, and keeps the bucket's `TransitionDefaultMinimumObjectSize` |
| Verify | Reads the rules back. If the backend stored a one-day rule without its prefix, or the read fails, it restores the previous configuration and the command exits `1` |

The command needs `s3:GetLifecycleConfiguration` and `s3:PutLifecycleConfiguration` on the bucket. Running it again changes nothing. The read and the write are not atomic, so do not edit the lifecycle configuration by other means while it runs.

The two base rules are never overwritten, because resetting a disabled 30-day rule could expire versions you chose to keep. The state rules are always reset: they cover only keys Atlas rewrites, never backup data, and a state rule without its prefix would put a one-day window over the whole bucket, `_meta/dek.enc` included. To keep a longer window for some state keys, raise `NoncurrentDays` on the matching `atlas-state-versions-*` rule. An enabled rule with its own prefix and any positive window is kept.

Run `atlas storage-check` to see which actions are missing from the enabled Atlas rules on the bucket. Each entry says whether `--apply-lifecycle` fixes it. A missing action is advisory and does not affect the readiness verdict.

Only commands that write create a bucket. Read-only commands (`list`, `read`, `status`, `verify`, `stats`, `list-users`) never create a bucket or a data key. They fail with `No backups found for tenant <id>` when the tenant has no stored key, so a mistyped `-t` cannot create an empty, billable bucket.

::: details Two runs creating the same bucket
When two runs start the first backup of a tenant at once, both see the bucket missing and both send `CreateBucket`.

| Backend answer | What Atlas does |
| --- | --- |
| `BucketAlreadyOwnedByYou` (AWS outside us-east-1, MinIO) | The losing run uses the bucket the other created |
| Success (AWS us-east-1, Ceph RGW) | Both runs proceed |
| `BucketAlreadyExists` | Another account owns the name. The run fails rather than write tenant data next to it |

Ceph RGW with `rgw_bucket_eexist_override` enabled returns `BucketAlreadyExists` for your own bucket too, and the run fails there as well.
:::

### Removing a bucket default retention

```bash
# AWS S3: rewrite the configuration without a rule
aws s3api put-object-lock-configuration --bucket atlas-<tenant_id> \
  --object-lock-configuration ObjectLockEnabled=Enabled

# MinIO
mc retention clear --default <alias>/atlas-<tenant_id>
```

Atlas locks each object it writes and needs no bucket default retention. OneDrive and SharePoint backups with `--retention-days` set one before 6.1.0, and `atlas storage-check` reports it when it finds one. Remove it, because a leftover default locks objects that should not be locked:

- every write of a run without `--retention-days`
- the staging copy of every large file. Atlas cannot remove a locked version, so the copy stays as a noncurrent version for the full period
- every version of every [owner lease](#owner-leases-and-conditional-writes)

Removing the default changes no existing object. Objects already written keep their retain-until date, and runs with `--retention-days` keep locking what they write. In `COMPLIANCE` mode, removing the default is allowed even though the locked objects themselves cannot be shortened.

### Migrating a legacy bucket

On AWS S3, which accepts `PutObjectLockConfiguration` on an existing versioned bucket, a legacy bucket can be made lock-capable in place, once:

```bash
aws s3api put-object-lock-configuration --bucket atlas-<tenant_id> \
  --object-lock-configuration ObjectLockEnabled=Enabled
```

::: warning This is permanent
AWS cannot disable Object Lock once it is on. Atlas never makes this call itself. OneDrive and SharePoint backups with `--retention-days` before 6.1.0 did, as a side effect of setting a bucket default retention.
:::

Everywhere else, move the tenant to a new lock-capable bucket. Atlas names the bucket `atlas-<tenant_id>` on whichever endpoint it uses, and bucket names are unique per endpoint (across all of AWS S3), so the new bucket must be on a different endpoint. Migrate one tenant at a time:

1. **Create a lock-capable bucket** named `atlas-<tenant_id>` on the new endpoint: `aws s3api create-bucket --bucket atlas-<tenant_id> --object-lock-enabled-for-bucket`, or `mc mb --with-lock` for MinIO.
2. **Copy into it.** Stop scheduled backups, then run `rclone copy legacy:atlas-<tenant_id> new:atlas-<tenant_id> --checksum` or `mc mirror legacy/atlas-<tenant_id> new/atlas-<tenant_id>`. Every object must keep its path, including `_meta/dek.enc`, because each object is encrypted with its location as associated data. Atlas refuses a backup into a copy that has data but not yet the key. See [Replica setup](/self-hosting/replication#rclone-or-mc-mirror).
3. **Point Atlas at the new endpoint.** Atlas finds the bucket from the tenant ID alone, so cutover changes the endpoint and keys, not the bucket name: `atlas config set s3.endpoint <new-endpoint>`, `s3.access-key`, and `s3.secret-key`. Atlas no longer reads the old bucket.
4. **Verify.** `atlas storage-check -t <id>` should report `lock-capable`. Then run the verify command for each workload, such as `atlas outlook verify -m <mailbox> -s <snapshot-id>`.
5. **Retire the old bucket** after one full backup cycle has succeeded against the new one.

Until a tenant is migrated, its legacy bucket keeps working for backups. Only `--retention-days` is affected.

## Protecting the tenant data key

Each tenant bucket stores its wrapped data key at `_meta/dek.enc`. Overwriting it would make every object encrypted with it permanently unreadable, so Atlas writes it once, create-only (`If-None-Match: *`). If two processes set up the same tenant at once, the second write fails with `412 Precondition Failed` and that process uses the key already stored.

Atlas creates a key only in a bucket that holds no backups. If the key object is lost, every backup into the bucket stops with exit `7` until you put it back or start with an empty bucket. See [Missing data key](/troubleshooting#missing-data-key).

Add a bucket policy that blocks overwrites, so a buggy or outdated client cannot replace the key. This example is for AWS S3, using the [`s3:if-none-match` condition key](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes-enforce.html):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DenyDekOverwrite",
      "Effect": "Deny",
      "Principal": "*",
      "Action": "s3:PutObject",
      "Resource": "arn:aws:s3:::atlas-*/_meta/dek.enc",
      "Condition": { "StringNotEquals": { "s3:if-none-match": "*" } }
    }
  ]
}
```

More ways to protect the key are in [The DEK object](/operations/storage-layout#the-dek-object).

## Conditional writes

```bash
atlas storage-check   # the `Conditional writes` row must read `supported`
```

Several objects depend on the backend enforcing write conditions: the data key, snapshot manifests, owner leases, and the identity registry. The backend must give these three answers:

| Write | Required answer |
| --- | --- |
| Create-only (`If-None-Match: *`) onto an existing object | Refused with `412` |
| Compare-and-swap (`If-Match`) with a stale ETag | Refused with `412` |
| Compare-and-swap (`If-Match`) with the current ETag | Accepted |

`atlas storage-check` probes all three and reports `supported`, `NOT ENFORCED` with the broken rule, or `not probed` with the reason.

On Garage 2.1.0, the Object Lock probe returns `501`. The table marks Object Lock as unsupported and still shows the conditional-write result. On Versity Gateway 1.11.0, both lifecycle readback and configuration writes are unsupported. When the gateway identifies itself in the lifecycle response, Atlas marks the bucket `not-ready`: it cannot configure automatic expiry of noncurrent versions or cleanup of delete markers and incomplete uploads. If a proxy hides that identity, a generic `501` on readback only establishes that the rules could not be checked. Atlas preserves existing rules by requiring a successful read before `--apply-lifecycle` writes.

### Atlas refuses a backend that does not enforce them

Every command that writes to the bucket runs the same probe before its first conditional write: backup, restore, delete, quarantine, `keys rewrap`, and `keys purge-old-wrappers`, from the CLI or the SDK. When the backend breaks a rule, the command fails with `ConditionalWritesNotEnforcedError` (`ATLAS_CONFIG_INVALID`, exit `6`) before it writes a lease, a data key, or backup data. This is the default, and no setting weakens it silently: the only way past it is an explicit opt-in that hands writer exclusion to you, described in [Backends without conditional writes](#backends-without-conditional-writes). See [Conditional writes are enforced or refused](/security#conditional-writes-are-enforced-or-refused) for why.

| Consideration | Detail |
| --- | --- |
| Frequency | Once per bucket per process. A tenant-wide run probes once, not once per owner. Reads, lists, `verify`, and `save` never probe |
| Requests | 5 `PUT`, 2 `GET`, 1 `DELETE`, and 1 `ListObjectVersions` on one plaintext object of about 30 bytes under `_meta/storage-check/`, plus one `DeleteObject` per version it left |
| Permissions | `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject`, `s3:ListBucketVersions`, and `s3:DeleteObjectVersion` on `_meta/storage-check/` |
| Bucket does not exist yet | The write goes ahead, so a first backup can create the bucket. The probe runs again at the next conditional write |
| Credentials may not write | The write goes ahead with a warning, and the process does not probe that bucket again. Read-only restore credentials keep working |
| A request fails | The write goes ahead with a warning, and the next conditional write probes again. A storage outage is never remembered as a refusal |
| Default retention | A bucket default retention locks the probe's versions until it ends, a few hundred bytes per process. See [Removing a bucket default retention](#removing-a-bucket-default-retention) |

::: warning Upgrading on Garage, CloudServer, or Ceph RGW before 20.1
Releases up to 7.2.0 only reported these backends in `storage-check` and ran anyway. Atlas now refuses to back up, restore, or delete there. Move the tenant buckets to a backend that enforces conditional writes before upgrading, or run Atlas in one of the [opt-in modes](#backends-without-conditional-writes).
:::

### Backend compatibility

Measured with single-node backends in Docker, 20 concurrent writers racing on one key with a create-only write:

| Backend | Create-only onto an existing object | Stale `If-Match` | Current `If-Match` | Race winners | Atlas |
| --- | --- | --- | --- | --- | --- |
| MinIO | Refused | Refused | Accepted | 1 of 20 | Runs |
| SeaweedFS 4.55 | Refused | Refused | Accepted | 1 of 20 | Runs |
| RustFS 1.0.6 | Refused | Refused | Accepted | 1 of 20 | Runs |
| Versity 1.11.0 | Refused | Refused | Accepted | 1 of 20 | Runs |
| Garage v2.1.0 | Accepted | Accepted | Accepted | 20 of 20 | Refused |
| Scality CloudServer 9.1.0 | Accepted | Accepted | Accepted | 20 of 20 | Refused |
| Ceph RGW 18.2.4 | Accepted | Refused | Refused | 20 of 20 | Refused |
| Hetzner Object Storage, versioned bucket | Not yet measured | Not yet measured | Not yet measured | Not yet measured | Not yet measured |

Provider documentation lists further gaps. Backblaze B2 answers `If-None-Match` with `501 Not Implemented`, so Atlas's conditional writes fail there. Hetzner Object Storage documents no support for conditional `PUT` on versioned buckets, and Atlas creates its buckets versioned. Its row stays unmeasured until someone runs the race against it: whether it ignores the headers or rejects them is not known. Both answers work in the [opt-in modes](#backends-without-conditional-writes), which send no conditional header. UpCloud applies the conditions to `PutObject` only, which is all Atlas needs, since it never sends them on `CopyObject` or `CompleteMultipartUpload`. Run `atlas storage-check` against any backend before you rely on it.

### Backends without conditional writes

```bash
export ATLAS_SINGLE_WRITER=1
atlas storage-check            # Writer exclusion: single writer, Status: ready
atlas outlook backup -m user@example.com
```

Some backends cannot enforce the three rules on a versioned bucket, and Object Lock needs versioning. Atlas refuses them by default. Two explicit opt-ins let it write there by moving the job of keeping writers apart from the bucket to you:

| Opt-in | For | What keeps two writers off one owner |
| --- | --- | --- |
| `ATLAS_SINGLE_WRITER=1` | CLI | You run one Atlas process per tenant at a time. Inside that process, operations exclude each other in memory with the same rules as the lease |
| `ownerExclusion` | SDK | Your host's exclusion, asked for each owner and tenant scope. See [Exclusion supplied by the host](/reference/sdk#exclusion-supplied-by-the-host) |

`atlas storage-check` and `checkStorage()` report the mode in effect (`writerExclusion`: `storage_lease`, `single_writer`, or `host_exclusion`). Every process and scheduler that writes a tenant must use the same mode: an opt-in process neither writes nor reads lease objects, so a default-mode process on the same tenant does not see it.

What replaces each conditional write:

| Write | Default mode | Opt-in mode |
| --- | --- | --- |
| Owner and tenant leases | Lease objects, create-only and compare-and-swap | None written. The exclusion grants the scope, so no lease versions or delete markers accumulate |
| Data key (`_meta/dek.enc`) on a new tenant | Create-only | Created while holding the tenant scope, then written create-only as checked by Atlas |
| Manifests, run indexes, Teams indexes | Create-only, then read back | Create-only as checked by Atlas, then read back as before |
| Identity registry, snapshot summary indexes, key re-wrap | Compare-and-swap on the ETag read | Compare-and-swap as checked by Atlas |
| Probe before the first conditional write | Once per bucket and process | Never runs. `storage-check` still runs it and reports the result |

A write checked by Atlas carries no `If-None-Match` or `If-Match` header, so a backend that ignores them and one that rejects them, for example with `501 Not Implemented`, both work. For each such write Atlas:

1. Queues it behind any other write to the same key in the process.
2. Sends `HeadObject`, and refuses the write as the backend would with `412` when the key exists (create-only) or has another ETag (compare-and-swap).
3. Sends a plain `PutObject`.
4. Sends `HeadObject` again, and fails with `another writer replaced the object right after this write` when the stored ETag is no longer the one its `PutObject` returned.

That costs two `HEAD` requests per conditional write, a handful per owner per run, and no new permission.

Within one process every rule still holds, because step 1 makes the check and the write atomic there. Across processes steps 2 and 3 are two requests, and step 4 sees only a replacement that lands before it. What the opt-in no longer guarantees:

- **One operation per owner across processes.** Only your exclusion or your scheduling keeps a second process off an owner. If it fails, two runs can overwrite each other's cursor, pointer, or summary index, as releases up to 7.2.0 could.
- **Every identity registry entry.** Backups of different owners in different processes may update `identity-registry.json` at the same moment, and one can drop entries the other just added. The next backup that looks up a dropped user records it again; a user who leaves Microsoft 365 before that has no record.
- **A refused snapshot ID collision.** Two writers on one owner in the same millisecond with the same random suffix overwrite instead of failing. This needs the exclusion to have failed first.

The data key keeps its guarantee: a new tenant's key is created only while the tenant scope is held, so two processes never encrypt with different keys, provided your exclusion keeps tenant scopes exclusive.

### Create-only snapshot objects and the read-back

```text
onedrive/manifests/<owner-id>/od-snap-1767225600000-a1b2c3.json   # PUT with If-None-Match: *, then one GET
onedrive/_meta/<owner-id>/delta.json                              # plain PUT, then one GET
```

Snapshot manifests, OneDrive and SharePoint version indexes, and Teams snapshot indexes are never rewritten, so Atlas writes them create-only like the data key. This needs nothing beyond what the data key needs. On a store that ignores the header, a snapshot ID collision overwrites instead of failing. Sync checkpoints are overwritten by every run and carry no condition.

After the upload, Atlas reads each manifest, run index, Teams index, and sync checkpoint back and compares it with what it sent. That is one `GET` of the object's own size per object, a fixed number per run:

| Workload | Extra `GET` requests per mailbox, owner, site, or team per run |
| --- | --- |
| Outlook | 2: manifest and cursor |
| OneDrive, SharePoint | 3: manifest, version index, and cursor |
| Contacts, Calendar | 2: manifest and cursor |
| Teams | 1: snapshot index |

A run that changed nothing writes no snapshot and reads back only its cursor. A large drive's manifest or cursor stored as [a head plus parts](/operations/storage-layout#large-manifests-and-cursors) adds one `PUT` and one `GET` per part written: every manifest part, create-only, and only the cursor parts whose items changed. The read-back needs no new permission, because backups already read from the bucket. See [Metadata is checked before and after it is stored](/security#metadata-is-checked-before-and-after-it-is-stored) for what each step proves.

### Owner leases and conditional writes

Atlas runs one operation at a time per mailbox, drive owner, site, or team. A backup, restore, deletion, or quarantine holds a small unencrypted lease object for its owner, and a second operation on the same owner fails with `ATLAS_OWNER_BUSY` (exit `12`) instead of overwriting the first one's state. A purge or key re-wrap holds one tenant lease, `_meta/tenant-lease.json`, and every owner operation of the tenant checks it. See [Concurrent operations](/reference/sdk#concurrent-operations) and [Owner leases](/operations/storage-layout#owner-leases).

| Consideration | Detail |
| --- | --- |
| Backend | Must enforce the [three conditional-write rules](#conditional-writes). Atlas refuses to take a lease on a backend that does not. In an [opt-in mode](#backends-without-conditional-writes) no lease object is written at all |
| Requests | Per operation: 2 to acquire and 2 to release, 3 when the delete is refused. While it runs: one `GET` per minute, and one `PUT` of about 200 bytes every 5 minutes. Nothing per object |
| Permissions | `s3:PutObject` and `s3:GetObject` on the lease objects, and `s3:DeleteObject` to remove a lease when its run ends |
| Delete denied | Under a policy that denies `DeleteObject`, such as on `_meta/*`, the run marks its lease released with a conditional `PUT`, and the object stays as a free lease |
| Versioned bucket | Each renewal replaces the lease, leaving one noncurrent version per 5 minutes of the run, plus a delete marker: at most 14 versions per held hour. The [one-day state-key rules](#lifecycle-rules) remove them |
| Other buckets | A bucket Atlas did not create, or created before the one-day rules existed, lacks them. Run `atlas storage-check --apply-lifecycle`, or the lease versions accumulate for 30 days or longer |
| Default retention | A lease is never written with retention, but a bucket default retention locks every version of it. See [Removing a bucket default retention](#removing-a-bucket-default-retention) |
| Clocks | Hosts that share a bucket must agree on the time to within a few minutes, because expiry compares one host's timestamp with another host's clock |

A 6-hour backup renews its lease 72 times, which in a versioned bucket is about 15 KB of noncurrent versions until the lifecycle rule removes them.

::: details How a lease is taken
The lease is taken with `If-None-Match: *`, renewed and taken over with `If-Match`, and read back after every acquire.
:::

### The identity registry under concurrent runs

```text
identity-registry.json  # one per tenant bucket, encrypted
```

Backups record every user they look up by email in one tenant-wide object, `identity-registry.json`. It is the only record of departed users that Microsoft 365 no longer resolves. Several backups of one tenant can run at once and each may add users, so every write is a compare-and-swap:

- The first registry is written create-only (`If-None-Match: *`).
- Every later write carries the ETag the registry was read at (`If-Match`).
- On `412 Precondition Failed`, or the `409 ConditionalRequestConflict` S3 returns when two conditional writes arrive together, Atlas re-reads the registry, applies its change on top of the other writer's, and tries again. After 8 attempts with a short jittered pause, the run fails with `ATLAS_STORAGE_FAILURE`.

On a backend that ignores `If-Match`, the last writer would win and concurrent runs would drop each other's new entries. On one that refuses the current ETag, every update would fail. Atlas refuses both before the first registry write, unless an [opt-in mode](#backends-without-conditional-writes) is set, where Atlas checks the ETag itself and runs in one process never lose an entry. See [Atlas refuses a backend that does not enforce them](#atlas-refuses-a-backend-that-does-not-enforce-them).

## Bulk deletes

`atlas delete --purge` and every workload's owner delete (`atlas outlook delete -m`, `atlas onedrive delete`, and the rest) stream the version listing and delete in batches:

| Setting | Value |
| --- | --- |
| Listing | One `ListObjectVersions` page at a time, up to 1,000 versions per page. The next page is requested only when a delete slot is free |
| Delete request | `DeleteObjects` with up to 1,000 keys, each addressed by version ID |
| Requests in flight | 4 |
| Version entries held | About 6,000 at most: the 4 batches in flight, the batch being filled, and one listing page |

Memory therefore depends on the batch size, not on the bucket. A purge of a 300 million version bucket holds no more than a purge of 10,000 versions, a few megabytes for typical keys. Size a container for the rest of the process, not for the bucket. The run takes about one request per 1,000 versions to list and one to delete, instead of one request per version.

Order is kept without sorting the listing in memory. Inside each scope, every manifest prefix the scope contains (`manifests/`, `<workload>/manifests/`, and their `_quarantine/` copies) is deleted to completion before the rest of the scope is listed. A purge then deletes the data key last, and the tenant lease after it. See [Erasure](/security#erasure).

### What a `DeleteObjects` response is counted as

Each key in the response is counted on its own, with the same rules as a single delete:

| Response entry | Counted as |
| --- | --- |
| Under `Deleted`, with the requested key and version ID | Deleted |
| Under `Errors`, with a message naming Object Lock retention or a legal hold | Retained |
| Under `Errors`, with `AccessDenied` and a lookup confirming unexpired retention or an active legal hold on the requested version | Retained |
| Under `Errors`, with no evidence of an active lock | Failed |
| Not mentioned in the response | Failed |

For a version delete that returns a generic HTTP `403`, or a batch entry that returns `AccessDenied`, Atlas reads the lock state for the exact version. The reads use `s3:GetObjectRetention` and `s3:GetObjectLegalHold`. If the available reads cannot confirm an active lock, the delete counts as failed. See [Required permissions for Amazon S3 API operations](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-with-s3-policy-actions.html).

Atlas sends the request with `Quiet` off, so every deletion is confirmed by name. It never sets `BypassGovernanceRetention`, so `GOVERNANCE` retention holds exactly as it does for a single delete. A request that fails as a whole after the client's retries, such as a connection reset, counts its keys as failed and the run continues with the next batch.

### Backends without `DeleteObjects`

The request carries a `Content-MD5` header next to the CRC32 checksum the AWS SDK adds, because some S3-compatible backends require `Content-MD5` on this call. A backend that still refuses the request as a whole gets one `DeleteObject` per version, 4 at a time, for the rest of the run. These responses trigger the fallback:

| Response | Typical cause |
| --- | --- |
| HTTP `501`, or `NotImplemented` | The backend does not implement `DeleteObjects`, or rejects the checksum header |
| HTTP `405`, or `MethodNotAllowed` | A gateway that does not pass the request through |
| `MissingContentMD5`, `InvalidDigest`, or `BadDigest` | The backend's integrity check on the request body |
| HTTP `400` whose message names `Content-MD5` or a checksum | The same, worded differently |

A refused request deleted nothing, so retrying its keys one at a time is safe. The fallback logs one warning per run that names the response. Any other refusal, a `403` included, is not read as missing support: the batch is counted as failed and reported. Tested against MinIO, including versions under `GOVERNANCE` and `COMPLIANCE` retention and a legal hold, which are reported as retained on both paths.

## Object size limits

Large files upload as an encrypted multipart stream to a staging object, then move to their final path with a server-side copy. S3 limits bound this:

| Limit | Value | How Atlas stays within it |
| --- | --- | --- |
| Parts per multipart upload | 10,000 | Upload parts are sized from the file's listed size, see below. Copy parts are 1 GiB, so 10,000 of them cover 9.8 TiB |
| Single `CopyObject` source | 5 GB | Larger sources are promoted with ranged `UploadPartCopy` requests |
| Object size | 5 TB | Never reached: Atlas refuses a file above 312.5 GiB |

### Upload part size

Each upload uses the smallest multiple of 8 MiB that keeps the file within 10,000 parts:

| Listed file size | Part size |
| --- | --- |
| Up to 78.1 GiB | 8 MiB |
| 78.1 to 156.3 GiB | 16 MiB |
| 156.3 to 234.4 GiB | 24 MiB |
| 234.4 to 312.5 GiB | 32 MiB |
| Above 312.5 GiB | Refused |

A 250 GB file (232.8 GiB), Microsoft 365's largest, uploads in 9,935 parts of 24 MiB.

Part size bounds memory. Part 1 carries the IV and the GCM authentication tag, which exist only after the last byte is encrypted, so it is held back until the end while the next part is assembled and uploaded. One stream therefore holds about two parts: 16 MiB for most files and at most about 64 MiB. A drive or library backup stores its files and versions one at a time, so it holds one such stream. The 32 MiB cap covers Microsoft 365's 250 GB file limit whether it is read in decimal or binary units.

A file above 312.5 GiB is refused before Atlas downloads or uploads any of it. The refusal names the 10,000-part limit and is recorded against the file as permanent, so it is not retried until the file changes. A file whose download runs past the size it was listed with is stopped before the part past the limit goes up. It is recorded as a failed file and retried on the next run at its new size.

The part size is a transport detail. The stored object is one contiguous ciphertext, and restore and verification read it without knowing how it was uploaded, so objects written with any part size restore with any Atlas 7 release.

::: warning Backends with fewer than 10,000 parts
Atlas assumes S3's 10,000 parts per multipart upload and does not read a lower limit from the backend. On a provider that allows fewer, such as Scaleway with 1,000, a file needing more parts than the provider allows fails at the backend when that part is uploaded. With 1,000 parts that is any file above 7.8 GiB. The failure is the storage backend's, so it fails the drive or library rather than the file. Check your provider's part limit against the largest files you back up.
:::

While the copy runs, the file is stored twice, so peak usage during a backup exceeds the stored size by the large files being copied at that moment. Atlas then deletes the staging object by its version ID. A delete by key would only add a delete marker in a versioned bucket and keep the whole file as a noncurrent version for 30 days. See [What the staging prefix costs](/operations/storage-usage#what-the-staging-prefix-costs) for the cases where a staging copy stays.

The copy happens inside the backend, so no file data returns through Atlas. Ciphertext, checksum, metadata, and Object Lock retention are the same whichever request is used. Retention on a ranged copy is set when the multipart upload starts.

## S3 timeouts and retries

```bash
# A backend behind a slow WAN link that pauses long on large copies
export ATLAS_S3_IDLE_TIMEOUT_MS=900000
export ATLAS_S3_MAX_ATTEMPTS=4
atlas storage-check
```

A backend that accepts a connection and never answers would otherwise hold a run, and the owner lease it renews, until someone kills the process. Atlas bounds every S3 request instead, and fails it as `ATLAS_STORAGE_UNAVAILABLE` (exit `3`), so a scheduled run ends and the next one can start.

| Setting | Variable / SDK option | Default | What it measures |
| --- | --- | --- | --- |
| Connection timeout | `ATLAS_S3_CONNECTION_TIMEOUT_MS` / `s3ConnectionTimeoutMs` | 10 s | Time for the TCP connection to open. Covers a firewall that drops packets or a host that is down |
| Idle timeout | `ATLAS_S3_IDLE_TIMEOUT_MS` / `s3IdleTimeoutMs` | 5 min | Time the request's socket may stay silent, no byte sent and none received, until the last byte of the answer. Restarts with every byte |
| Attempts | `ATLAS_S3_MAX_ATTEMPTS` / `s3MaxAttempts` | 3 | Attempts per request, the first one included |

The idle timeout is not a limit on how long a request takes. A part upload or a large download on a slow link keeps moving bytes and never reaches it, however long it runs. It ends only an attempt where nothing crosses the socket for the whole interval: a backend that stopped answering, or a server-side operation that sends nothing until it finishes. The 5-minute default lets a 5 GB `CopyObject` complete at 17 MB/s on a backend that sends no progress bytes while it copies. AWS S3 sends keep-alive whitespace during long copies and multipart completions, so it never sits silent that long. Raise the timeout for a slower backend that does not.

While Atlas downloads an object, only the time it waits for the backend counts. When Atlas itself reads slowly, for example because Microsoft Graph takes the restored file slower than the backend sends it, the clock stops.

Atlas sets no wall-clock request timeout. The AWS SDK's `requestTimeout` runs from the start of the request until the response headers arrive, which includes sending the whole body, so it would fail a part upload on a slow link.

### Retries

Each request retries timeouts, connection errors, `429`, `500`, `502`, `503`, and `504` up to its attempt limit, with exponential backoff and full jitter: a random wait up to 100 ms doubling per retry (500 ms after throttling), capped at 20 s, and stretched toward a `Retry-After` hint by at most 5 s. Other `4xx` answers are not retried.

An answer that stalls or breaks off in its body is retried the same way and counts against the same attempts. Every attempt reads the object from its first byte, so an object replaced in between comes back whole in its newer version. The exception is an object Atlas reads as a stream: a OneDrive or SharePoint file above 4 MiB in a restore or save, and every OneDrive or SharePoint file in a full verification. In a restore or save, part of it is already in use when the body fails, so Atlas does not repeat that read. The command fails with `ATLAS_STORAGE_UNAVAILABLE` after one idle timeout, or at once when the connection breaks. A verification keeps nothing from the first read, so it reads the object once more from its start.

Every request has its own attempts. The AWS SDK's default shares one retry budget across the whole process (500 tokens, 10 per timeout or connection retry, refilled by one per success), so a burst of about 50 retried failures early in a run left later requests with no retry until hundreds of requests had succeeded. Atlas never shares retries between requests. Its own concurrency settings bound the extra load, at most the attempt limit per request.

### How long a dead backend takes to fail

| Backend state | Fails after, with defaults |
| --- | --- |
| Connection refused | Immediately on each attempt, under 1 s in total |
| Host unreachable, packets dropped | 3 × 10 s plus backoff, about 30 s |
| Accepts the connection, never answers | 3 × 5 min plus backoff, about 15 min |
| Sends the headers at once, then stalls in the body | 3 × 5 min plus backoff, about 15 min. 5 min for an object read as a stream |

The longest silent wait for one request is `attempts × (connection timeout + 2 × idle timeout)` plus at most 0.3 s of backoff, about 30 min with the defaults. That takes a backend that uses up nearly the whole connection timeout, then nearly the whole idle timeout before its headers, and then stalls in the body, on every attempt. Time in which bytes keep arriving comes on top and has no limit.

A request that ends this way is reported with its last cause, such as `TimeoutError` or `ECONNREFUSED`. An HTTP answer, even a `503` after every attempt, is reported as that answer instead. See [Exit codes](/reference/cli#exit-codes).

::: warning Turning a timeout off
Setting either timeout to `0` turns it off, for the headers and the body alike. A backend that stops answering then holds the run until someone kills the process.
:::

## Measuring a storage backend

When you run Atlas against a storage service you do not operate, provider metrics are often unavailable. An SDK host can measure the backend with [storage request events](/reference/storage-request-events): one event per S3 request with its latency, the time it waited for a connection, SDK retries and backoff after throttling, and the payload size. The CLI does not report these events.

| Reading | Meaning |
| --- | --- |
| `networkMs` on small requests (`HeadObject`, manifest reads) | The backend's latency as Atlas sees it, including the network path |
| `retryDelayMs` with `errorType: 'SlowDown'` | The backend is throttling Atlas. Lower the concurrency or add backend capacity |
| High `socketWaitMs` with normal `networkMs` | The backend is healthy. Atlas is queueing requests behind its own 50-connection pool |

## See also

- [Storage layout](/operations/storage-layout): every object in the bucket
- [Immutability](/operations/immutability): Object Lock and retention
- [Scheduling and bandwidth](/self-hosting/scheduling)
- [Replica setup](/self-hosting/replication)
