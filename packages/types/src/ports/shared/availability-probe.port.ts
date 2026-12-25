/**
 * A connector that can ask Graph one cheap question about the mailbox, drive, site or team a backup
 * reads. The run asks it once an item has spent its retries: an answer means the item is at fault,
 * no answer means Graph is down for the whole run (issue #1161).
 */
export interface AvailabilityProbeConnector<Target> {
  /**
   * Sends one read of the target with the permission a backup of it needs, and resolves when Graph
   * answers with a success. Optional: a run on a connector without it treats every spent retry
   * budget as an outage.
   */
  probe_availability?(target: Target): Promise<void>;
}
