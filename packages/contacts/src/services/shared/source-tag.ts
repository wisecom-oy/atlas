import {
  atlas_property_id,
  extended_property_value,
} from '@wisecom/atlas-core/services/shared/restore-target/atlas-extended-property';

/**
 * Single-value extended property that tags a contact Atlas restored with the id of the contact it
 * was restored from, so a repeated restore recognises its own earlier output.
 */
export const SOURCE_CONTACT_PROPERTY_ID = atlas_property_id('AtlasSourceContactId');

/**
 * Single-value extended property that says whether a restored contact's photo is on it. It is set
 * next to the source tag, never instead of it, so a release that does not know it still recognises
 * the contact. A contact without it had no photo, or was restored before Atlas recorded this.
 */
export const PHOTO_STATE_PROPERTY_ID = atlas_property_id('AtlasContactPhotoState');

/** Whether a restored contact still waits for its photo. */
export type PhotoState = 'pending' | 'written';

/** Whether a restore created the contact but did not finish its photo. */
export function is_photo_pending_on(contact: Readonly<Record<string, unknown>>): boolean {
  return extended_property_value(contact, PHOTO_STATE_PROPERTY_ID) === 'pending';
}

/** The extended property that records the state of a restored contact's photo. */
export function photo_state_property(state: PhotoState): Record<string, string> {
  return { id: PHOTO_STATE_PROPERTY_ID, value: state };
}

/** The source contact id a contact was restored from, or undefined when Atlas did not create it. */
export function source_tag_of(contact: Readonly<Record<string, unknown>>): string | undefined {
  return extended_property_value(contact, SOURCE_CONTACT_PROPERTY_ID);
}

/** The extended property that tags a restored contact with its source contact id. */
export function source_tag_property(source_contact_id: string): Record<string, string> {
  return { id: SOURCE_CONTACT_PROPERTY_ID, value: source_contact_id };
}
