import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearFailures, recordFailure, waitSeconds } from '../src/limit.ts';

test('five wrong tries in 15 minutes means a wait; it ends when the oldest is 15 minutes old', () => {
  const keys = ['ip:test-1', 'email:a@test'];
  const t0 = 1_000_000;
  for (let i = 0; i < 4; i++) recordFailure(keys, t0 + i * 1000);
  assert.equal(waitSeconds(keys, t0 + 5000), 0);
  recordFailure(keys, t0 + 5000);
  assert.equal(waitSeconds(keys, t0 + 6000), 15 * 60 - 6);
  assert.equal(waitSeconds(keys, t0 + 15 * 60_000 + 1), 0);
});

test('the email limit holds across addresses, and a success clears it', () => {
  for (let i = 0; i < 5; i++) recordFailure([`ip:spread-${i}`, 'email:b@test'], 2_000_000 + i);
  assert.ok(waitSeconds(['ip:new', 'email:b@test'], 2_000_010) > 0);
  clearFailures(['ip:new', 'email:b@test']);
  assert.equal(waitSeconds(['ip:new', 'email:b@test'], 2_000_020), 0);
});
