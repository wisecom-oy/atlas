/**
 * Checks that SharePoint library traffic on `/drives/{id}` is classified
 * `sharepoint` once the run has seen the library named under `/sites/`, while
 * every other drive stays `onedrive` (issue #904).
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { tap_library_listing, LISTING_CAP_BYTES } from '../relay/library-listing-tap.mjs';
import {
  apply_library_service,
  create_library_registry,
  drive_id_of,
  is_library_listing,
  library_ids_in_body,
  site_drive_id_of,
} from '../request/sharepoint-libraries.mjs';
import { read_observations, read_run, run_cli, write_script } from './run-harness.mjs';

/**
 * Sequential child: lists a site's libraries (the fake Graph names item-1 to
 * item-3, gzip encoded), waits until the outage window, then reads a library,
 * an unknown drive, a user's drive, and a library named only in a site path.
 */
const LIBRARY_CHILD = `
import { writeFileSync } from 'node:fs';
const G = 'https://graph.microsoft.com/v1.0';
const obs = {};
const get = async (name, url) => { const res = await fetch(G + url); await res.text(); obs[name] = res.status; };
const t0 = Date.now();
await get('listing', '/sites/contoso.sharepoint.com,site-1/drives?$select=id,name&gzip=1');
await new Promise((r) => setTimeout(r, Math.max(0, t0 + 400 - Date.now())));
await get('library', '/drives/item-2/root/delta');
await get('other_drive', '/drives/b%21other/root/delta');
await get('user_drive', '/users/u1/drive/root/delta');
await get('site_library', '/sites/site-2/drives/lib-9/items/root/children');
await get('site_library_by_drive', '/drives/lib-9/items/x');
writeFileSync(process.env.OBS_FILE, JSON.stringify(obs));
`;

/** The services the journal recorded, in request order. */
function journaled_services(entries) {
  return [...entries].sort((a, b) => a.seq - b.seq).map((e) => e.service);
}

/** Runs the library child under an outage of `service` and returns its run and observations. */
async function run_library_scenario({ work, fake, script, service }) {
  const name = `run-libraries-${service}`;
  const run_dir = join(work, name);
  const obs_file = join(work, `${name}.json`);
  const result = await run_cli(
    [
      'run',
      '--profile',
      'passthrough',
      '--outage',
      `${service}:250ms:3s`,
      '--upstream',
      fake.base,
      '--quiet',
      '--out',
      run_dir,
      '--',
      process.execPath,
      script,
    ],
    { cwd: work, env: { OBS_FILE: obs_file } },
  );
  assert.equal(result.code, 0, `${name} failed:\n${result.stderr}`);
  return { obs: read_observations(obs_file), ...read_run(run_dir) };
}

/** Collects every chunk a tapped body yields, and whether the ids were known before its end. */
async function drain_tapped(tapped, registry, id) {
  const chunks = [];
  for (;;) {
    const { value, done } = await tapped.next();
    if (done) return { chunks, known_at_end: registry.has(id) };
    chunks.push(value);
  }
}

/** Builds a fake exchange and upstream response for a library listing. */
function listing_exchange(body, encoding) {
  const ex = { service: 'sharepoint', method: 'GET', path: '/v1.0/sites/s/drives' };
  const headers = { 'content-type': 'application/json' };
  if (encoding) headers['content-encoding'] = encoding;
  return { ex, up_res: { statusCode: 200, headers }, body };
}

/** Unit checks for the path and body helpers and the listing tap. */
async function run_library_unit_checks(check) {
  await check('drive ids are read from /drives, /sites/.../drives and listing bodies', () => {
    assert.equal(drive_id_of('/v1.0/drives/b!Ab/root/delta'), 'b!Ab');
    assert.equal(drive_id_of('/v1.0/drives/b%21Ab/items/1?$select=id'), 'b!Ab');
    assert.equal(drive_id_of("/v1.0/drives('b!Ab')/root/delta?token=x"), 'b!Ab');
    assert.equal(drive_id_of('/v1.0/users/u/drives/d/root'), null);
    assert.equal(drive_id_of('/v1.0/drives'), null);
    assert.equal(site_drive_id_of('/v1.0/sites/s/drives/d/items/1'), 'd');
    assert.equal(site_drive_id_of('/v1.0/sites/s/drives'), null);
    assert.ok(is_library_listing('GET', '/v1.0/sites/s/drives?$select=id,name'));
    assert.ok(is_library_listing('get', '/v1.0/sites/s/drive'));
    assert.ok(!is_library_listing('GET', '/v1.0/sites/s/drive/root/delta'));
    assert.ok(!is_library_listing('POST', '/v1.0/sites/s/drives'));
    assert.ok(!is_library_listing('GET', '/v1.0/users/u/drives'));
    assert.deepEqual(library_ids_in_body('{"value":[{"id":"a"},{"name":"x"},{"id":"b"}]}'), [
      'a',
      'b',
    ]);
    assert.deepEqual(library_ids_in_body('{"id":"c"}'), ['c']);
    assert.deepEqual(library_ids_in_body('{"value":'), []);
  });
  await check('only a named library moves from onedrive to sharepoint', () => {
    const registry = create_library_registry();
    registry.remember('b!lib');
    assert.equal(
      apply_library_service('onedrive', '/v1.0/drives/b!lib/root/delta', registry),
      'sharepoint',
    );
    assert.equal(
      apply_library_service('onedrive', '/v1.0/drives/b!own/root/delta', registry),
      'onedrive',
    );
    assert.equal(
      apply_library_service('onedrive', '/v1.0/users/u/drive/root/delta', registry),
      'onedrive',
    );
    assert.equal(
      apply_library_service('sharepoint', '/v1.0/sites/s/drives', registry),
      'sharepoint',
    );
    assert.equal(apply_library_service('transfer', '/drives/b!lib/x', registry), 'transfer');
  });
  await check(
    'a listing is passed through unchanged and its ids are known before it ends',
    async () => {
      const text = '{"value":[{"id":"lib-a"},{"id":"lib-b"}]}';
      const zipped = gzipSync(Buffer.from(text));
      const parts = [zipped.subarray(0, 7), zipped.subarray(7)];
      const registry = create_library_registry();
      const { ex, up_res } = listing_exchange(null, 'gzip');
      const body = (async function* () {
        yield* parts;
      })();
      const { chunks, known_at_end } = await drain_tapped(
        tap_library_listing(ex, up_res, body, registry),
        registry,
        'lib-b',
      );
      assert.ok(Buffer.concat(chunks).equals(zipped));
      assert.ok(known_at_end && registry.has('lib-a'));

      const big = create_library_registry();
      const oversized = (async function* () {
        yield Buffer.from('{"value":[{"id":"lib-c"}],"pad":"');
        yield Buffer.alloc(LISTING_CAP_BYTES, 'x');
        yield Buffer.from('"}');
      })();
      const plain = listing_exchange(null, null);
      await drain_tapped(tap_library_listing(plain.ex, plain.up_res, oversized, big), big, 'lib-c');
      assert.ok(!big.has('lib-c'), 'a listing over the cap was learned');
    },
  );
}

/** Runs the unit checks, then the library scenario under a sharepoint and a onedrive outage. */
export async function run_sharepoint_library_checks({ work, fake, check }) {
  await run_library_unit_checks(check);
  const script = write_script(work, 'library-child.mjs', LIBRARY_CHILD);

  const sharepoint = await run_library_scenario({ work, fake, script, service: 'sharepoint' });
  await check('a sharepoint outage hits library requests on /drives, not OneDrive drives', () => {
    assert.deepEqual(sharepoint.obs, {
      listing: 200,
      library: 503,
      other_drive: 200,
      user_drive: 200,
      site_library: 503,
      site_library_by_drive: 503,
    });
    assert.deepEqual(journaled_services(sharepoint.entries), [
      'sharepoint',
      'sharepoint',
      'onedrive',
      'onedrive',
      'sharepoint',
      'sharepoint',
    ]);
  });

  const onedrive = await run_library_scenario({ work, fake, script, service: 'onedrive' });
  await check(
    'a onedrive outage still hits OneDrive drives and spares SharePoint libraries',
    () => {
      assert.deepEqual(onedrive.obs, {
        listing: 200,
        library: 200,
        other_drive: 503,
        user_drive: 503,
        site_library: 200,
        site_library_by_drive: 200,
      });
    },
  );
}
