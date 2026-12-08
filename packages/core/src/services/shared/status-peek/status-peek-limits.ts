/**
 * Pages a status peek reads per delta (an Outlook folder, a calendar, a contact folder) before it
 * stops and reports its count as a lower bound. Counting exactly would mean downloading every
 * pending item, which is the backup's job; 5 pages answers "how much is waiting" for any routine
 * incremental and caps a container whose delta was reset to a few requests.
 */
export const STATUS_PEEK_MAX_PAGES = 5;
