import { describe, it, expect } from 'vitest';
import {
  cursor_describes_head,
  resumable_container_links,
} from '@/services/shared/snapshot-manifests/delta-cursor-binding';

describe('cursor_describes_head', () => {
  it('trusts a cursor bound to the current head', () => {
    expect(cursor_describes_head('snap-2', 'snap-2')).toBe(true);
  });

  it('distrusts a cursor bound to a snapshot that is no longer the head (#704)', () => {
    expect(cursor_describes_head('snap-2', 'snap-1')).toBe(false);
  });

  it('distrusts any cursor when no readable manifest exists (#703)', () => {
    expect(cursor_describes_head('snap-2', undefined)).toBe(false);
    expect(cursor_describes_head(undefined, undefined)).toBe(false);
  });

  it('keeps trusting a cursor written before the binding while a head exists', () => {
    expect(cursor_describes_head(undefined, 'snap-1')).toBe(true);
  });
});

describe('resumable_container_links', () => {
  const links = { 'c-1': 'link-1' };
  const head = (snapshot_id: string | undefined, unreadable_keys: string[] = []) => ({
    manifest: snapshot_id === undefined ? undefined : { snapshot_id },
    unreadable_keys,
  });

  it('resumes the links of a cursor bound to the readable head', () => {
    expect(resumable_container_links(links, 'snap-2', head('snap-2'))).toEqual(links);
  });

  it('keeps a cursor written before the binding while a head exists', () => {
    expect(resumable_container_links(links, undefined, head('snap-1'))).toEqual(links);
  });

  it('drops the links of a cursor that outlived its snapshot (#704)', () => {
    expect(resumable_container_links(links, 'snap-2', head('snap-1'))).toEqual({});
  });

  it('drops every link when no manifest exists, as for a mailbox never backed up', () => {
    expect(resumable_container_links(undefined, undefined, head(undefined))).toEqual({});
    expect(resumable_container_links(links, 'snap-1', head(undefined))).toEqual({});
  });

  it('drops every link while a newer manifest is unreadable, since the backup reads in full (#631)', () => {
    expect(resumable_container_links(links, 'snap-2', head('snap-2', ['k']))).toEqual({});
  });
});
