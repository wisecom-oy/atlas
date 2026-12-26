import assert from 'node:assert/strict';
import {
  back_up_healthy,
  content_keys,
  DAY_MS,
  expected_date,
  EXTENDING,
  locks,
  record_retention_calls,
  start_retention_step,
  type RetentionRig,
  type RetentionScenario,
} from '@/testing/retention-extension/retention-rig';

/** Two items backed up with a lock at the start of a step. */
async function two_locked_items(rig: RetentionRig): Promise<void> {
  start_retention_step(rig);
  rig.put('a');
  rig.put('b');
  await back_up_healthy(rig, EXTENDING);
}

/** Every content object, and every document of a chain, has to be locked until `date`. */
function assert_locked_until(rig: RetentionRig, date: number): void {
  const found = locks(rig);
  const keys = rig.is_chain ? [...found.keys()] : content_keys(rig);
  assert.ok(content_keys(rig).length > 0);
  for (const key of keys) assert.equal(found.get(key), date, key);
}

/** The newest manifest is the last document written, and the only one locked until `date`. */
function newest_documents(rig: RetentionRig, date: number): string[] {
  return [...locks(rig)]
    .filter(([key, until]) => !rig.is_content(key) && until === date)
    .map(([key]) => key);
}

/** What a backup with `extend_retention` does to the objects its snapshot reuses (issue #1214). */
export const RETENTION_SCENARIOS: readonly RetentionScenario[] = [
  {
    name: 'locks reused objects as long as the objects a later run writes',
    run: async (rig): Promise<void> => {
      await two_locked_items(rig);
      const first_date = expected_date();
      assert_locked_until(rig, first_date);
      rig.move_clock(31 * DAY_MS);
      rig.put('c');

      const { report } = await back_up_healthy(rig, EXTENDING);

      assert.ok(expected_date() > first_date);
      assert_locked_until(rig, expected_date());
      assert.equal(report?.failed, 0);
      assert.equal(report.checked_all_content, true);
      assert.ok(report.extended >= 2);
      assert.ok(newest_documents(rig, expected_date()).length > 0);
    },
  },
  {
    name: 'leaves reused objects as they are without the option',
    run: async (rig): Promise<void> => {
      await two_locked_items(rig);
      const before = locks(rig);
      const calls = record_retention_calls(rig);
      rig.move_clock(31 * DAY_MS);
      rig.put('c');

      const { report } = await back_up_healthy(rig, {
        object_lock_request: { mode: 'GOVERNANCE', retention_days: 90 },
      });

      assert.equal(report, undefined);
      assert.deepEqual(calls, { read: [], set: [] });
      const after = locks(rig);
      for (const key of content_keys(rig).filter((key) => before.has(key))) {
        assert.equal(after.get(key), before.get(key));
      }
    },
  },
  {
    name: 'extends nothing and looks at no known content again within one step',
    run: async (rig): Promise<void> => {
      await two_locked_items(rig);
      const known = new Set(content_keys(rig));
      const calls = record_retention_calls(rig);
      for (const item of ['c', undefined]) {
        rig.move_clock(DAY_MS);
        if (item) rig.put(item);
        const { report } = await back_up_healthy(rig, EXTENDING);
        assert.equal(report?.checked_all_content, false);
        assert.equal(report.extended, 0);
      }
      assert.deepEqual(calls.set, []);
      assert.deepEqual(
        calls.read.filter((key) => known.has(key)),
        [],
      );
      assert_locked_until(rig, expected_date());
    },
  },
  {
    name: 'extends the newest snapshot when nothing changed since',
    run: async (rig): Promise<void> => {
      await two_locked_items(rig);
      rig.move_clock(31 * DAY_MS);
      const { report } = await back_up_healthy(rig, EXTENDING);
      assert.ok((report?.extended ?? 0) >= 3);
      assert_locked_until(rig, expected_date());
    },
  },
  {
    name: 'locks objects an unlocked or shorter backup left behind',
    run: async (rig): Promise<void> => {
      start_retention_step(rig);
      rig.put('a');
      await back_up_healthy(rig);
      rig.put('b');
      await back_up_healthy(rig, { object_lock_request: { retention_days: 1 } });
      rig.put('c');
      await back_up_healthy(rig, EXTENDING);
      assert_locked_until(rig, expected_date());
    },
  },
  {
    name: 'never shortens a longer lock and never changes the mode of one in force',
    run: async (rig): Promise<void> => {
      await two_locked_items(rig);
      const [longer, governed] = content_keys(rig);
      const far = new Date(Date.now() + 900 * DAY_MS);
      await rig.bucket.ctx.storage.set_retention!(longer!, {
        mode: 'GOVERNANCE',
        retain_until: far,
      });
      rig.move_clock(31 * DAY_MS);
      await back_up_healthy(rig, {
        object_lock_request: { mode: 'COMPLIANCE', retention_days: 90, extend_retention: true },
      });
      assert.deepEqual(rig.bucket.retention_of(longer!)?.retain_until, far);
      assert.deepEqual(rig.bucket.retention_of(governed!), {
        mode: 'GOVERNANCE',
        retain_until: new Date(expected_date()),
      });
    },
  },
  {
    name: 'reports a refused extension as an error and tries again in the next run',
    run: async (rig): Promise<void> => {
      await two_locked_items(rig);
      const refused = content_keys(rig)[0]!;
      let refusing = true;
      record_retention_calls(rig, (key) => refusing && key === refused);
      rig.move_clock(31 * DAY_MS);
      const failed = await rig.back_up(EXTENDING);
      assert.equal(failed.healthy, false);
      assert.equal(failed.report?.failed, 1);
      assert.match(failed.errors.join('\n'), /1 object\(s\).*AccessDenied/);

      refusing = false;
      const { report } = await back_up_healthy(rig, EXTENDING);
      assert.equal(report?.extended, 1);
      assert_locked_until(rig, expected_date());
    },
  },
  {
    name: 'extends a manifest again after a prune replaced it with a shorter lock',
    run: async (rig): Promise<void> => {
      await two_locked_items(rig);
      const { storage } = rig.bucket.ctx;
      const documents = newest_documents(rig, expected_date());
      const shorter = { mode: 'GOVERNANCE' as const, retain_until: new Date(Date.now() + DAY_MS) };
      for (const key of documents) {
        rig.bucket.set_raw(key, rig.bucket.raw(key)!);
        await storage.set_retention!(key, shorter);
      }
      const { report } = await back_up_healthy(rig, EXTENDING);
      assert.equal(report?.extended, documents.length);
      assert.equal(report.checked_all_content, false);
      assert.deepEqual(newest_documents(rig, expected_date()), documents);
    },
  },
  {
    name: 'looks at everything again after a run without the option, or with force_full',
    run: async (rig): Promise<void> => {
      await two_locked_items(rig);
      const full = await back_up_healthy(rig, { ...EXTENDING, force_full: true });
      assert.equal(full.report?.checked_all_content, true);
      rig.put('c');
      await back_up_healthy(rig, { object_lock_request: { retention_days: 1 } });
      const { report } = await back_up_healthy(rig, EXTENDING);
      assert.equal(report?.checked_all_content, true);
      assert_locked_until(rig, expected_date());
    },
  },
];
