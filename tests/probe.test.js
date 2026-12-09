import { test } from 'node:test';
import assert from 'node:assert/strict';
import { disallowed } from '../scripts/probe-stfs.mjs';

test('probe: robots.txt respekteras', () => {
  const robots = 'User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /rdt/admin\nAllow: /rdt/admin/ok\n';
  assert.equal(disallowed(robots, '/rdt/defaultstfs.aspx'), false);
  assert.equal(disallowed(robots, '/rdt/admin/x'), true);
  assert.equal(disallowed(robots, '/rdt/admin/ok/1'), false);
  assert.equal(disallowed('User-agent: *\nDisallow: /', '/x'), true);
  assert.equal(disallowed('', '/x'), false);
});
