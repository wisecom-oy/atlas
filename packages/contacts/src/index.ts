/**
 * The Contacts workload. Contacts and Calendar are the two mailbox workloads with full snapshots,
 * and they differ in values rather than behaviour, so their shared logic lives once in `core`
 * (#1040): `full-snapshot-manifest-store`, `full-snapshot-verification`,
 * `full-snapshot-prune-target`, `full-snapshot-deletion` and `full-snapshot-quarantine-target`.
 *
 * What still pairs up by name with `packages/calendar` falls into two groups. Binders hold the
 * workload's values and stay one per workload: `container.ts`, `storage-keys.ts`, the manifest and
 * delta cursor repositories, and the verification, prune, deletion and quarantine services, each a
 * class implementing its own port with its own tokens. Catalog, restore, backup and save carry
 * real differences and are tracked in #1077.
 */
export * from '@/adapters/index';
export * from '@/services/index';
export { bind_contacts } from '@/container';
