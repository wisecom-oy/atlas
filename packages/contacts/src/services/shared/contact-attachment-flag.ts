import { is_record } from '@/services/shared/json-record';

/**
 * PidTagHasAttachments. Exchange computes it from a contact's attachment table, and a contact
 * photo is stored as an attachment, so every contact with a photo carries it as true. The
 * client-set PidLidHasPicture flag is not relied on because nothing forces a client to set it.
 */
export const HAS_ATTACHMENTS_PROPERTY_ID = 'Boolean 0x0E1B';

/** Graph returns the property id without leading zeros and in lower case: `Boolean 0xe1b`. */
const RETURNED_PROPERTY_ID = /^Boolean 0x0*e1b$/i;

/** Whether a contact is known to carry no attachment, and so no photo. False when Graph did not say. */
export function has_no_attachment(contact: Readonly<Record<string, unknown>>): boolean {
  const properties = contact['singleValueExtendedProperties'];
  if (!Array.isArray(properties)) return false;
  return (properties as unknown[]).some(
    (property) =>
      is_record(property) &&
      typeof property['id'] === 'string' &&
      RETURNED_PROPERTY_ID.test(property['id']) &&
      String(property['value']).toLowerCase() === 'false',
  );
}
