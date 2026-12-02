import assert from 'node:assert/strict';
import {formatMatchMinute} from '../web/src/utils/matchMinute.mjs';

assert.equal(formatMatchMinute(93, 'second'), '90+3');
assert.equal(formatMatchMinute(94, 'H2'), '90+4');
assert.equal(formatMatchMinute(48, 'first'), '45+3');
assert.equal(formatMatchMinute(51, '1H'), '45+6');
assert.equal(formatMatchMinute(90, 'second'), '90');
assert.equal(formatMatchMinute(93, null), '93');
assert.equal(formatMatchMinute(70, 'second'), '70');
assert.equal(formatMatchMinute(110, 'extra_time'), '110');
assert.equal(formatMatchMinute(108, 'extra_time_1'), '105+3');
assert.equal(formatMatchMinute(123, 'extra_time_2'), '120+3');
assert.equal(formatMatchMinute(123, null), '123', 'extra-time stoppage is not inferred from the minute alone');
console.log('PASS stoppage-time labels require an explicit match phase');
