/** A delta item both drive providers accept, as the shared mapper builds it from Graph. */
export interface StubTreeItem {
  readonly item_id: string;
  readonly drive_id: string;
  readonly kind: 'file' | 'folder';
  readonly file_name: string;
  readonly parent_path: string;
  readonly parent_id?: string;
  readonly size_bytes: number;
  readonly deleted: boolean;
  readonly etag?: string;
  readonly web_url?: string;
  readonly is_root?: boolean;
}

/** One delta answer, in the shape both drive connectors return. */
export interface StubTreeDelta {
  drive_id: string;
  delta_link: string;
  items: StubTreeItem[];
  reset_detected: boolean;
}

/**
 * A drive with folders that answers delta the way Graph was observed to: a changed item comes with
 * every folder above it, a renamed or moved folder comes without the items below it, and a deleted
 * folder comes with all of them, nameless and without a path.
 */
export interface StubFolderTreeDrive {
  readonly drive_id: string;
  readonly root_id: string;
  readonly add_folder: (name: string, parent_id?: string) => string;
  readonly add_file: (name: string, parent_id?: string) => string;
  /** Changes a file's content, and with it the file's eTag. */
  readonly edit_file: (item_id: string) => void;
  /** Renames an item; only the item's own eTag moves, never that of the items below it. */
  readonly rename: (item_id: string, name: string) => void;
  readonly move: (item_id: string, parent_id: string) => void;
  readonly remove: (item_id: string) => void;
  /** The live item as a read by id answers it, or undefined. */
  readonly read: (item_id: string) => StubTreeItem | undefined;
  /** Everything that exists when `delta_link` is undefined, else the changes since that link. */
  readonly delta: (delta_link?: string) => StubTreeDelta;
  /** The link each delta read resumed from, in order; undefined is a full listing. */
  readonly requested_links: (string | undefined)[];
}

interface TreeNode {
  readonly item_id: string;
  readonly drive_id: string;
  readonly kind: 'file' | 'folder';
  name: string;
  parent_id: string | undefined;
  revision: number;
  changed_at: number;
  deleted: boolean;
}

type TreeNodes = ReadonlyMap<string, TreeNode>;

/** The folders above a node, the root first. */
function ancestors(nodes: TreeNodes, node: TreeNode): TreeNode[] {
  const parent = node.parent_id === undefined ? undefined : nodes.get(node.parent_id);
  return parent === undefined ? [] : [...ancestors(nodes, parent), parent];
}

function path_of(nodes: TreeNodes, node: TreeNode): string {
  const folders = ancestors(nodes, node).slice(1);
  return `/${folders.map((folder) => folder.name).join('/')}`;
}

/** The node as the shared mapper builds it: a deleted one has no name, path or eTag. */
function to_item(nodes: TreeNodes, node: TreeNode): StubTreeItem {
  const { item_id, kind, name, parent_id, deleted } = node;
  const parent_path = deleted ? '/' : path_of(nodes, node);
  return {
    item_id,
    drive_id: node.drive_id,
    kind,
    file_name: deleted ? '' : name,
    parent_path,
    ...(parent_id !== undefined && { parent_id }),
    size_bytes: 8,
    deleted,
    ...(!deleted && {
      etag: `${item_id},${node.revision}`,
      web_url: `https://files.test${parent_path}/${name}`,
    }),
    ...(parent_id === undefined && { is_root: true }),
  };
}

/** Graph gives the root folder of every drive on one site the same item id. */
const STUB_ROOT_ITEM_ID = 'item-root';

/** Builds an empty drive holding only its root. */
export function stub_folder_tree_drive(drive_id = 'drive-1'): StubFolderTreeDrive {
  const root_id = STUB_ROOT_ITEM_ID;
  const nodes = new Map<string, TreeNode>();
  const requested_links: (string | undefined)[] = [];
  let clock = 0;
  const node_of = (item_id: string): TreeNode => {
    const node = nodes.get(item_id);
    if (!node || node.deleted) throw new Error(`stub drive has no item ${item_id}`);
    return node;
  };
  const add = (kind: TreeNode['kind'], name: string, parent_id: string | undefined): string => {
    const item_id = parent_id === undefined ? root_id : `${drive_id}-${nodes.size}`;
    const changed_at = ++clock;
    nodes.set(item_id, {
      item_id,
      drive_id,
      kind,
      name,
      parent_id,
      revision: 1,
      changed_at,
      deleted: false,
    });
    return item_id;
  };
  const change = (item_id: string, fields: Partial<Pick<TreeNode, 'name' | 'parent_id'>>): void => {
    const node = node_of(item_id);
    Object.assign(node, fields, { revision: node.revision + 1, changed_at: ++clock });
  };
  add('folder', 'root', undefined);
  return {
    drive_id,
    root_id,
    requested_links,
    add_folder: (name, parent_id = root_id) => add('folder', name, parent_id),
    add_file: (name, parent_id = root_id) => add('file', name, parent_id),
    edit_file: (item_id): void => change(item_id, {}),
    rename: (item_id, name): void => change(item_id, { name }),
    move: (item_id, parent_id): void => change(item_id, { parent_id }),
    remove: (item_id): void => {
      const removed = node_of(item_id);
      const below = [...nodes.values()].filter((node) => ancestors(nodes, node).includes(removed));
      const changed_at = ++clock;
      for (const node of [removed, ...below]) Object.assign(node, { deleted: true, changed_at });
    },
    read: (item_id): StubTreeItem | undefined => {
      const node = nodes.get(item_id);
      return node === undefined || node.deleted ? undefined : to_item(nodes, node);
    },
    delta: (delta_link): StubTreeDelta => {
      requested_links.push(delta_link);
      const since = delta_link === undefined ? 0 : Number(delta_link.split(':')[1]);
      const changed = [...nodes.values()].filter(
        (node) => node.changed_at > since && (delta_link !== undefined || !node.deleted),
      );
      const listed = new Set(changed.flatMap((node) => [...ancestors(nodes, node), node]));
      return {
        drive_id,
        // The select fields a current link pins; without them a run lists the drive afresh.
        delta_link: `link:${clock}:package,shared`,
        items: [...listed].map((node) => to_item(nodes, node)),
        reset_detected: false,
      };
    },
  };
}
