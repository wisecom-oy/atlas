/**
 * Self-check cases for faults that demand a restart (`delta_resync_410`, `delta_token_expired`).
 * Graph forbids re-requesting the rejected link, so verdict 7 must accept a usable response from
 * the restarted listing (`listing_key`) instead, and verdict 5 must report a reused rejected link.
 */
import assert from 'node:assert/strict';
import { rec, report_for, run_json, verdict } from './report-selfcheck-fixtures.mjs';

const RESYNC = { fault: 'delta_resync_410', status: 410, graph_error: 'resyncRequired' };
const EXPIRED = { fault: 'delta_token_expired', status: 400, graph_error: 'syncStateNotFound' };
const TEAMS = 'graph.microsoft.com/v1.0/teams/{id}/channels/{id}/messages';
const MAIL = 'graph.microsoft.com/v1.0/users/{upn}/mailFolders/{id}/messages/delta';
const DRIVE = 'graph.microsoft.com/v1.0/drives/{id}/root/delta';

/** One request in a listing; `key` names the exact URL and doubles as its identity. */
function in_listing(t, listing, o) {
  return rec({ t, listing_key: listing, identity: o.key, page: null, cursor: null, ...o });
}

/** A delta request carrying a link: page 1 of its listing unless `page` says otherwise. */
function link_page(t, listing, o) {
  return in_listing(t, listing, { kind: 'delta', cursor: 'delta', page: 1, ...o });
}

async function verdicts(ws, name, lines, run = run_json()) {
  const { model } = await report_for(ws, name, { lines, run });
  return { v5: verdict(model, 5), v7: verdict(model, 7) };
}

/** Restart checks as `[name, async (workspace) => void]`. */
export const restart_checks = [
  [
    'verdicts 5 and 7: a Teams resync answered by reading /messages is a satisfied restart',
    async (ws) => {
      const teams = { service: 'teams' };
      const lines = [
        link_page(0, 'channel', { ...teams, ...RESYNC, key: 'link', url: `${TEAMS}/delta` }),
        in_listing(100, 'channel', { ...teams, ...RESYNC, key: 'start', url: `${TEAMS}/delta` }),
        in_listing(200, 'channel', { ...teams, key: 'list', url: TEAMS }),
      ];
      const { v5, v7 } = await verdicts(ws, 'restart-teams', lines);
      assert.equal(v7.verdict, 'PASS', v7.summary);
      assert.deepEqual([v7.evidence.never_satisfied, v7.evidence.satisfied_by_restart], [0, 2]);
      assert.match(v7.summary, /restarted listing/);
      assert.equal(v5.verdict, 'PASS', v5.summary);
      assert.deepEqual([v5.evidence.restart_demanded, v5.evidence.abandoned], [1, 0]);
      assert.equal(v5.evidence.listing_keyed_by, 'listing_key');
    },
  ],
  [
    'verdicts 5 and 7: an Outlook or drive restart in another URL form satisfies the demand',
    async (ws) => {
      const mail = [
        in_listing(0, 'folder', { key: 'first', base_key: 'atlas-form', url: MAIL }),
        link_page(100, 'folder', {
          ...EXPIRED,
          url: MAIL,
          key: 'p2',
          base_key: 'graph-form',
          page: 2,
        }),
        in_listing(200, 'folder', { key: 'first', base_key: 'atlas-form', url: MAIL }),
      ];
      const drive = { service: 'onedrive', url: DRIVE };
      const drives = [
        link_page(0, 'drive', { ...drive, ...RESYNC, key: 'saved', base_key: 'graph-form' }),
        in_listing(100, 'drive', { ...drive, kind: 'delta', key: 'fresh', base_key: 'atlas-form' }),
      ];
      for (const [name, lines] of [
        ['restart-mail', mail],
        ['restart-drive', drives],
      ]) {
        const { v5, v7 } = await verdicts(ws, name, lines);
        assert.equal(v7.verdict, 'PASS', `${name}: ${v7.summary}`);
        assert.equal(v7.evidence.satisfied_by_restart, 1, name);
        assert.equal(v5.verdict, 'PASS', `${name}: ${v5.summary}`);
        assert.equal(v5.evidence.restart_demanded, 1, name);
      }
    },
  ],
  [
    'verdict 7: a resync whose listing is never read again still fails with exit 0',
    async (ws) => {
      const lines = [
        link_page(0, 'drive', { ...RESYNC, service: 'onedrive', key: 'saved', url: DRIVE }),
        in_listing(100, 'other-drive', { service: 'onedrive', key: 'elsewhere', url: DRIVE }),
      ];
      const { v5, v7 } = await verdicts(ws, 'restart-never', lines);
      assert.equal(v7.verdict, 'FAIL', v7.summary);
      assert.deepEqual([v7.evidence.never_satisfied, v7.evidence.satisfied_by_restart], [1, 0]);
      assert.equal(v5.verdict, 'WARN');
      assert.equal(v5.evidence.abandoned, 1);
    },
  ],
  [
    'verdict 5 reports the rejected link requested again after a resync',
    async (ws) => {
      const lines = [
        link_page(0, 'folder', { url: MAIL, key: 'p1' }),
        link_page(100, 'folder', { ...RESYNC, url: MAIL, key: 'p2', page: 2 }),
        link_page(200, 'folder', { url: MAIL, key: 'p2', page: 2 }),
      ];
      const { v5 } = await verdicts(ws, 'restart-reused-link', lines);
      assert.equal(v5.verdict, 'WARN', v5.summary);
      assert.equal(v5.evidence.rejected_link_reused, 1);
      assert.equal(v5.evidence.resumed_same_page, 0);
      assert.match(v5.summary, /requested again a link the server had rejected/);
      assert.match(v5.examples[0], /\(page 2\)$/);
    },
  ],
  [
    'verdict 7: a failed fault that demands no restart is not satisfied by a restart',
    async (ws) => {
      const lines = [
        in_listing(0, 'folder', { url: MAIL, key: 'first' }),
        link_page(100, 'folder', {
          url: MAIL,
          key: 'p2',
          page: 2,
          fault: 'server_500',
          status: 500,
        }),
        in_listing(200, 'folder', { url: MAIL, key: 'first' }),
      ];
      const { v5, v7 } = await verdicts(ws, 'restart-undemanded', lines);
      assert.equal(v7.verdict, 'FAIL', v7.summary);
      assert.deepEqual([v7.evidence.never_satisfied, v7.evidence.satisfied_by_restart], [1, 0]);
      assert.equal(v5.verdict, 'WARN');
      assert.equal(v5.evidence.restart_undemanded, 1);
    },
  ],
];
