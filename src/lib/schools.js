import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schoolNames = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../../data/schools.json'), 'utf8')
);

const normalizeKey = (value) => value
  .normalize('NFKD')
  .replace(/\p{M}/gu, '')
  .toLowerCase()
  .replace(/æ/g, 'ae')
  .replace(/[øö]/g, 'o')
  .replace(/[åä]/g, 'a')
  .replace(/&/g, ' and ')
  .replace(/[^\p{L}\p{N}]+/gu, ' ')
  .trim()
  .replace(/\s+/g, ' ');

const canonicalSchools = new Map(
  schoolNames.map((name) => [normalizeKey(name), name])
);

const normalizeInstitutionKey = (value) => normalizeKey(value)
  .replace(/\bnext\b/g, ' ')
  .replace(/\b(?:gymnasium|gymnas|htx|hhx|stx|hf|eux|eud|ib)\b/g, ' ')
  .replace(/\bog\b/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const institutionCandidates = new Map();
for (const name of schoolNames) {
  const key = normalizeInstitutionKey(name);
  if (!key) continue;
  const candidates = institutionCandidates.get(key) || new Set();
  candidates.add(name);
  institutionCandidates.set(key, candidates);
}

const uniqueInstitutionNames = new Map(
  [...institutionCandidates]
    .filter(([, candidates]) => candidates.size === 1)
    .map(([key, candidates]) => [key, candidates.values().next().value])
);

export const normalizeSchoolName = (value) => {
  if (typeof value !== 'string') return null;

  const cleaned = value
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
    .replace(/\s+/g, ' ');
  if (!cleaned) return null;

  const exactMatch = canonicalSchools.get(normalizeKey(cleaned));
  if (exactMatch) return exactMatch;

  return uniqueInstitutionNames.get(normalizeInstitutionKey(cleaned)) || cleaned;
};

export const getSchoolAggregationKey = (value) => {
  const canonicalName = normalizeSchoolName(value);
  if (!canonicalName) return null;

  const exactKey = normalizeKey(canonicalName);
  const institutionKey = normalizeInstitutionKey(canonicalName);
  return uniqueInstitutionNames.has(institutionKey) ? institutionKey : exactKey;
};
