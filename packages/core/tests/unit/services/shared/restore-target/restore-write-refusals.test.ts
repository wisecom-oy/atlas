/**
 * Issue #1161: Graph answers a missing write grant and the refusal of one item with the same code.
 * An accepted write tells them apart; without one, a bounded number of refusals is tried (#871).
 */
import { describe, expect, it } from 'vitest';
import {
  AuthError,
  GraphAccessRefusedError,
  MissingGraphPermissionsError,
} from '@wisecom/atlas-types';
import {
  refused_item,
  RestoreWriteRefusals,
} from '@/services/shared/restore-target/restore-write-refusals';

function missing_grant(): MissingGraphPermissionsError {
  return new MissingGraphPermissionsError('HTTP 403. Grant Mail.ReadWrite with admin consent.', {
    permissions: ['Mail.ReadWrite'],
    status_code: 403,
    graph_code: 'ErrorAccessDenied',
  });
}

describe('RestoreWriteRefusals', () => {
  it('gives an item its own refusal once a write was accepted, however many are refused', () => {
    const refusals = new RestoreWriteRefusals();
    refusals.record_accepted_write();

    for (let i = 0; i < 100; i++) {
      expect(refusals.attribute_item(missing_grant())).toBeInstanceOf(GraphAccessRefusedError);
    }
    expect(refusals.missing_grant).toBeUndefined();
  });

  it('keeps the first missing grant when nothing was accepted', () => {
    const refusals = new RestoreWriteRefusals();
    const first = missing_grant();

    refusals.attribute_item(first);
    refusals.attribute_item(missing_grant());

    expect(refusals.missing_grant).toBe(first);
    expect(() => refusals.throw_missing_grant()).toThrow(first);
  });

  it('forgets the early refusals once a later write is accepted', () => {
    const refusals = new RestoreWriteRefusals();
    refusals.attribute_item(missing_grant());
    refusals.record_accepted_write();

    expect(refusals.missing_grant).toBeUndefined();
    expect(() => refusals.throw_missing_grant()).not.toThrow();
  });

  it('returns the missing grant itself at the 20th refusal without an accepted write', () => {
    const refusals = new RestoreWriteRefusals();
    const first = missing_grant();
    const failures = [first, ...Array.from({ length: 19 }, missing_grant)].map((err) =>
      refusals.attribute_item(err),
    );

    expect(failures.slice(0, 19).every((f) => f instanceof GraphAccessRefusedError)).toBe(true);
    expect(failures[19]).toBe(first);
  });

  it('keeps a container refusal a missing grant until a write was accepted', () => {
    const err = missing_grant();

    expect(new RestoreWriteRefusals().attribute_container(err)).toBe(err);
    expect(new RestoreWriteRefusals(true).attribute_container(err)).toBeInstanceOf(
      GraphAccessRefusedError,
    );
  });
});

describe('refused_item', () => {
  it('names the status and code without advising a grant, and keeps the cause', () => {
    const err = missing_grant();

    expect(refused_item(err)).toMatchObject({
      message: 'Microsoft Graph refused this write with 403 ErrorAccessDenied',
      cause: err,
    });
  });

  it('returns any other error unchanged, a refused credential included', () => {
    const err = new AuthError('refused credentials');

    expect(refused_item(err)).toBe(err);
  });
});
