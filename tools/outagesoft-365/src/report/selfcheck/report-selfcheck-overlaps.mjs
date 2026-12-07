/**
 * Self-check cases for "Inferred timeouts": a re-send that arrives while the previous exchange on
 * the same URL is still open. Covers delay faults, which stay clean for data, beside the failure
 * faults that were always listed.
 */
import assert from 'node:assert/strict';
import { rec, report_for, verdict } from './report-selfcheck-fixtures.mjs';

const ok = (t, key, extra = {}) => rec({ t, key, ...extra });

/** A clean 200 that a delay fault held open for `total` ms. */
const delayed = (t, key, fault, total) =>
  rec({ t, key, fault, forwarded: true, status: 200, total });

const INFERRED_TABLE = /Inferred timeouts:[^\n]*\n\n([\s\S]*?)\n\n/;

function inferred_table(md) {
  return md.match(INFERRED_TABLE)?.[1] ?? '';
}

function overlap(model, fault_id) {
  return model.response.relations.overlaps.find((o) => o.fault_id === fault_id);
}

/** Overlap checks as `[name, async (workspace) => void]`. */
export const overlap_checks = [
  [
    'a re-send while a delay fault holds the exchange open is an inferred timeout',
    async (ws) => {
      const { model, md } = await report_for(ws, 'delay-overlap', {
        lines: [
          delayed(0, 'a', 'slow_first_byte', 85000),
          ok(61000, 'a'),
          delayed(1000, 'b', 'slow_body', 100000),
          ok(62000, 'b'),
        ],
      });
      assert.equal(overlap(model, 'slow_first_byte').resent_after_ms.max, 61000);
      assert.equal(overlap(model, 'slow_body').resent_after_ms.max, 61000);
      const table = inferred_table(md);
      assert.match(table, /`slow_first_byte` \| 1 \| 1m 01s/);
      assert.match(table, /`slow_body` \| 1 \| 1m 01s/);
      // Delay stays clean for data: no chain, and verdicts 6 and 7 see no failure or corruption.
      assert.equal(model.response.chains.total, 0);
      assert.equal(verdict(model, 6).verdict, 'NOT OBSERVED');
      assert.equal(verdict(model, 7).verdict, 'NOT OBSERVED');
    },
  ],
  [
    'a delayed answer the client waited for is not an inferred timeout',
    async (ws) => {
      const { model, md } = await report_for(ws, 'delay-waited', {
        lines: [delayed(0, 'a', 'slow_first_byte', 75000), ok(80000, 'a')],
      });
      assert.deepEqual(model.response.relations.overlaps, []);
      assert.match(inferred_table(md), /_None\._/);
    },
  ],
  [
    'a slow exchange without a fault is not an inferred timeout',
    async (ws) => {
      const { model } = await report_for(ws, 'slow-unfaulted', {
        lines: [ok(0, 'u', { total: 90000 }), ok(61000, 'u')],
      });
      assert.deepEqual(model.response.relations.overlaps, []);
    },
  ],
  [
    'a re-send while no_response holds the exchange open is still an inferred timeout',
    async (ws) => {
      const { model, md } = await report_for(ws, 'no-response-overlap', {
        lines: [
          rec({
            t: 0,
            key: 'c',
            fault: 'no_response',
            status: null,
            outcome: 'no_response',
            total: 120000,
          }),
          ok(60000, 'c'),
        ],
      });
      assert.equal(overlap(model, 'no_response').resent_after_ms.max, 60000);
      assert.match(inferred_table(md), /`no_response` \| 1 \| 1m 00s/);
      assert.equal(model.response.chains.total, 1);
    },
  ],
];
