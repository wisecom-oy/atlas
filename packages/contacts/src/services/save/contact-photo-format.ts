/** An image format recognised from a photo's leading bytes. */
export interface ContactPhotoFormat {
  /** The vCard 3.0 `TYPE` of an embedded photo. */
  readonly vcard_type: string;
  /** The extension the photo is written under in the archive. */
  readonly extension: string;
}

const FORMATS: readonly (ContactPhotoFormat & { readonly magic: readonly number[] })[] = [
  { vcard_type: 'JPEG', extension: 'jpg', magic: [0xff, 0xd8, 0xff] },
  { vcard_type: 'PNG', extension: 'png', magic: [0x89, 0x50, 0x4e, 0x47] },
  { vcard_type: 'GIF', extension: 'gif', magic: [0x47, 0x49, 0x46, 0x38] },
];

/**
 * The format of a stored photo, judged by its bytes alone. Graph does not record one with the
 * photo, and Exchange returns JPEG in practice. Undefined for anything else.
 */
export function detect_photo_format(bytes: Buffer): ContactPhotoFormat | undefined {
  const match = FORMATS.find(({ magic }) => magic.every((byte, index) => bytes[index] === byte));
  return match === undefined
    ? undefined
    : { vcard_type: match.vcard_type, extension: match.extension };
}
