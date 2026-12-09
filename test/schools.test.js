import test from 'node:test';
import assert from 'node:assert/strict';
import { getSchoolAggregationKey, normalizeSchoolName } from '../src/lib/schools.js';

test('matches official school names despite case, punctuation, and spacing changes', () => {
  assert.equal(
    normalizeSchoolName('  aabenraa   statsskole '),
    'Aabenraa Statsskole'
  );
  assert.equal(
    normalizeSchoolName('Aabenraa-Statsskole'),
    'Aabenraa Statsskole'
  );
});

test('provides the same aggregation key for unlisted spelling variants', () => {
  assert.equal(
    getSchoolAggregationKey('My Local School'),
    getSchoolAggregationKey(' MY   LOCAL-SCHOOL ')
  );
});

test('merges school aliases into the unique official institution name', () => {
  assert.equal(
    normalizeSchoolName('NEXT Sukkertoppen'),
    'Sukkertoppen Gymnasium, HTX'
  );
  assert.equal(
    getSchoolAggregationKey('NEXT Sukkertoppen Gymnasium'),
    getSchoolAggregationKey('NEXT Sukkertoppen')
  );
  assert.equal(
    getSchoolAggregationKey('Sukkertoppen'),
    getSchoolAggregationKey('Sukkertoppen Gymnasium, HTX')
  );
});

test('returns null for missing or non-text school names', () => {
  assert.equal(normalizeSchoolName('  '), null);
  assert.equal(normalizeSchoolName(null), null);
  assert.equal(getSchoolAggregationKey(''), null);
});
