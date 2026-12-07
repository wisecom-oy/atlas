/**
 * Checks of read-only `$batch` detection: a batch of GETs is idempotent, and
 * every body that is not plainly one fails closed and stays a write.
 */
import assert from 'node:assert/strict';
import { is_read_only_batch_body, mark_read_only_batch } from '../request/batch-idempotency.mjs';

const body = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));
const sub = (id, method) => ({ id, method, url: `/me/messages/${id}` });

/** An exchange as the relay holds it after describe_request and the body pre-read. */
function exchange(overrides) {
  return { method: 'POST', kind: 'batch', idempotent: false, ...overrides };
}

/** Registers the read-only batch checks. */
export async function run_batch_idempotency_checks(check) {
  await check('a $batch whose sub-requests are all GET is read-only, in any letter case', () => {
    assert.ok(is_read_only_batch_body(body({ requests: [sub('1', 'GET'), sub('2', 'get')] })));
    assert.ok(is_read_only_batch_body(body({ requests: [sub('1', 'Get')] })));
  });
  await check('a $batch with any non-GET sub-request is a write', () => {
    for (const method of ['POST', 'PATCH', 'PUT', 'DELETE', 'HEAD']) {
      const requests = [sub('1', 'GET'), sub('2', method)];
      assert.equal(is_read_only_batch_body(body({ requests })), false, method);
    }
  });
  await check('a $batch body that is not plainly a batch of GETs fails closed', () => {
    const cases = {
      'empty body': Buffer.alloc(0),
      'not JSON': body('requests=GET'),
      'truncated JSON': body('{"requests":[{"id":"1","method":"GET"'),
      'JSON null': body('null'),
      'JSON array': body([sub('1', 'GET')]),
      'no requests': body({ value: [sub('1', 'GET')] }),
      'requests not an array': body({ requests: { 0: sub('1', 'GET') } }),
      'empty requests': body({ requests: [] }),
      'sub-request without a method': body({ requests: [{ id: '1', url: '/me' }] }),
      'method not a string': body({ requests: [{ id: '1', method: ['GET'], url: '/me' }] }),
      'method with whitespace': body({ requests: [sub('1', ' GET')] }),
      'method with a newline': body({ requests: [sub('1', 'GET\n')] }),
      'sub-request not an object': body({ requests: ['GET'] }),
      'sub-request null': body({ requests: [sub('1', 'GET'), null] }),
      'not a buffer': '{"requests":[{"id":"1","method":"GET"}]}',
    };
    for (const [name, value] of Object.entries(cases)) {
      assert.equal(is_read_only_batch_body(value), false, name);
    }
  });
  await check('only a pre-read POST $batch of GETs is marked idempotent', () => {
    const read_only = body({ requests: [sub('1', 'GET')] });
    const marked = exchange({ body_buffer: read_only });
    mark_read_only_batch(marked);
    assert.equal(marked.idempotent, true);
    // Over the pre-read cap, chunked or not JSON: no body_buffer, so the POST rule stands.
    const unread = exchange({});
    mark_read_only_batch(unread);
    assert.equal(unread.idempotent, false);
    const mixed = exchange({
      body_buffer: body({ requests: [sub('1', 'GET'), sub('2', 'POST')] }),
    });
    mark_read_only_batch(mixed);
    assert.equal(mixed.idempotent, false);
    const other_write = exchange({ kind: 'write', body_buffer: read_only });
    mark_read_only_batch(other_write);
    assert.equal(other_write.idempotent, false);
  });
}
