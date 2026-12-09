/**
 * The segment a drive backup belongs to, by id and as the field that names it in what the run
 * writes: `{ owner_id }` on OneDrive, `{ site_id }` on SharePoint. The field arrives as a ready
 * object rather than a field name, so the shared builders can place it in their objects and still
 * return each provider's own type without a cast.
 */
export interface DriveOwnerSegment<TField extends object> {
  readonly id: string;
  readonly field: TField;
}
