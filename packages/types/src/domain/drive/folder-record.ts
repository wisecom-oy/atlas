/**
 * One folder of a drive as a delta cursor remembers it, keyed by the folder's item id. A path is
 * resolved by walking `parent_id` up to the drive root, so renaming a folder changes one record.
 *
 * The root is keyed by its drive id instead, and the folders in it name the drive id as their
 * parent: Graph gives the root folder of every drive on one site the same item id.
 */
export interface DriveFolderRecord {
  readonly name: string;
  /** Key of the containing folder. Absent on the drive root. */
  readonly parent_id?: string;
  /** Set on the drive root only: its item id. The cursor then holds the drive's folders in full. */
  readonly root_id?: string;
}
