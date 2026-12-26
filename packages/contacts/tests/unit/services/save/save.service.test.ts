import 'reflect-metadata';

import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, NotFoundError } from '@wisecom/atlas-types';
import {
  CONTACTS_MAILBOX,
  CONTACTS_SNAPSHOT,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-snapshots';
import {
  JPEG,
  collecting_stream,
  contacts_save_rig,
  entries_of,
  index_of,
  two_contacts,
} from './save-harness';

describe('ContactsSaveService', () => {
  it('writes each contact as a vCard, its JSON and its photo, grouped by folder', async () => {
    const { service } = contacts_save_rig(two_contacts);
    const { stream, body } = collecting_stream();

    const result = await service.save_snapshot('tenant-1', CONTACTS_MAILBOX, {
      snapshot_id: CONTACTS_SNAPSHOT,
      output: stream,
    });
    const entries = entries_of(await body);

    expect(result).toMatchObject({
      contacts_saved: 2,
      photos_saved: 1,
      folders_saved: 2,
      errors: [],
      interrupted: false,
      output_path: '',
    });
    const paths = [...entries.keys()];
    expect(paths).toEqual([
      expect.stringMatching(/^folders\/Contacts-[0-9a-f]{8}\/Ada-[0-9a-f]{8}\.vcf$/),
      expect.stringMatching(/^folders\/Contacts-[0-9a-f]{8}\/Ada-[0-9a-f]{8}\.json$/),
      expect.stringMatching(/^folders\/Contacts-[0-9a-f]{8}\/Ada-[0-9a-f]{8}\.jpg$/),
      expect.stringMatching(/^folders\/Sub-[0-9a-f]{8}\/Bob-[0-9a-f]{8}\.vcf$/),
      expect.stringMatching(/^folders\/Sub-[0-9a-f]{8}\/Bob-[0-9a-f]{8}\.json$/),
      'contacts.json',
    ]);
    const ada_vcard = entries.get(paths[0] ?? '')?.toString('utf8') ?? '';
    expect(ada_vcard.replace(/\r\n /g, '')).toContain(
      `PHOTO;ENCODING=b;TYPE=JPEG:${JPEG.toString('base64')}`,
    );
    expect(entries.get(paths[2] ?? '')).toEqual(JPEG);
    expect(JSON.parse(entries.get(paths[1] ?? '')?.toString('utf8') ?? '')).toEqual({
      id: 'c-ada',
      displayName: 'Ada',
    });
    expect(index_of(entries)).toMatchObject({
      snapshot_id: CONTACTS_SNAPSHOT,
      complete: true,
      interrupted: false,
      contacts_in_snapshot: 2,
      contacts_not_reached: 0,
      left_out: [],
    });
  });

  it('names a damaged contact and a missing photo instead of writing a silently shorter archive', async () => {
    const { service, objects, manifests } = contacts_save_rig(two_contacts);
    const [bob, ada] = manifests.saved[0]?.entries ?? [];
    objects[bob?.storage_key ?? ''] = Buffer.from('tampered');
    delete objects[ada?.photo_storage_key ?? ''];
    const { stream, body } = collecting_stream();

    const result = await service.save_snapshot('tenant-1', CONTACTS_MAILBOX, {
      snapshot_id: CONTACTS_SNAPSHOT,
      output: stream,
    });
    const entries = entries_of(await body);

    expect(result.contacts_saved).toBe(1);
    expect(result.photos_saved).toBe(0);
    expect(result.errors).toEqual([
      'contact "Ada": photo left out, object is missing from storage',
      'contact "Bob": left out, object does not match its recorded checksum',
    ]);
    // Ada is still written, without her photo.
    expect([...entries.keys()].filter((path) => path.includes('/Ada-'))).toHaveLength(2);
    expect(index_of(entries)).toMatchObject({
      complete: false,
      left_out: [
        { contact_id: 'c-ada', object: 'photo', reason: 'object is missing from storage' },
        { contact_id: 'c-bob', object: 'contact' },
      ],
    });
  });

  it.skipIf(platform() === 'win32')(
    'writes an owner-only archive, or the mode the caller asks for (issue #1144)',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'atlas-contacts-mode-'));
      try {
        const { service } = contacts_save_rig(two_contacts);
        const save_with = async (name: string, options: { output_mode?: number }) => {
          const output_path = join(dir, name);
          await service.save_snapshot('tenant-1', CONTACTS_MAILBOX, {
            snapshot_id: CONTACTS_SNAPSHOT,
            output_path,
            ...options,
          });
          return (await stat(output_path)).mode & 0o777;
        };

        expect(await save_with('default.zip', {})).toBe(0o600);
        expect(await save_with('shared.zip', { output_mode: 0o640 })).toBe(0o640);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  it('publishes an interrupted file export with an index that says it is incomplete', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'atlas-contacts-save-'));
    try {
      const { service } = contacts_save_rig(two_contacts);
      const path = join(dir, 'out.zip');
      let checks = 0;

      // The first check is before any contact; the second stops after the first one.
      const result = await service.save_snapshot('tenant-1', CONTACTS_MAILBOX, {
        snapshot_id: CONTACTS_SNAPSHOT,
        output_path: path,
        should_interrupt: () => ++checks > 2,
      });
      const entries = entries_of(await readFile(path));

      expect(result).toMatchObject({ interrupted: true, contacts_saved: 1, output_path: path });
      expect(index_of(entries)).toMatchObject({
        complete: false,
        interrupted: true,
        contacts_not_reached: 1,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('refuses an unknown snapshot and destroys the caller stream', async () => {
    const { service } = contacts_save_rig(two_contacts);
    const { stream } = collecting_stream();

    await expect(
      service.save_snapshot('tenant-1', CONTACTS_MAILBOX, {
        snapshot_id: 'ct-snap-missing',
        output: stream,
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(stream.destroyed).toBe(true);
  });

  it('refuses both a stream and a path', async () => {
    const { service } = contacts_save_rig(two_contacts);
    const { stream } = collecting_stream();

    await expect(
      service.save_snapshot('tenant-1', CONTACTS_MAILBOX, {
        snapshot_id: CONTACTS_SNAPSHOT,
        output: stream,
        output_path: 'out.zip',
      }),
    ).rejects.toBeInstanceOf(ConfigError);
  });

  it('returns an interrupted result without reading storage when stopped before it starts', async () => {
    const { service } = contacts_save_rig(two_contacts);
    const { stream } = collecting_stream();

    const result = await service.save_snapshot('tenant-1', CONTACTS_MAILBOX, {
      snapshot_id: CONTACTS_SNAPSHOT,
      output: stream,
      should_interrupt: () => true,
    });

    expect(result).toMatchObject({ interrupted: true, contacts_saved: 0 });
    expect(stream.destroyed).toBe(true);
  });
});
