/**
 * The Contacts workload. Contacts and Calendar are the two mailbox workloads with full snapshots,
 * and they differ in values rather than behaviour, so their shared logic lives once in `core`
 * (#1040), in `full-snapshot-*` modules: the manifest store and save, the cursor store, the
 * catalog, verification, prune, deletion and quarantine flows, the status peek, and the stats
 * read. The link-trust rule that backup and status both apply is `resumable_container_links` in
 * `delta-cursor-binding`.
 *
 * What still pairs up by name with `packages/calendar` falls into two groups. Binders hold the
 * workload's values and stay one per workload: `container.ts`, `storage-keys.ts`, the manifest and
 * delta cursor repositories, and the catalog, verification, prune, deletion, quarantine, status
 * and stats services, each a class implementing its own port with its own tokens and item
 * readers. Restore, backup and save carry real differences (the per-item writer and loop, and
 * vCard against iCalendar) and are tracked in #1077.
 */
export * from '@/adapters/index';
export * from '@/services/index';
export { bind_contacts } from '@/container';
