// Mirror of columnToCamelCase in packages/shared/src/utils/duplicate-ipo-merge.ts: the underscore before a
// digit is dropped too (ronw_weighted_3y -> ronwWeighted3y). Detection scripts import this one copy;
// scripts/tests/column-camel-case.test.mjs fails if the shared rule changes and this one does not.
export const columnToCamelCase = (column) => column.replace(/_([a-z0-9])/g, (_m, ch) => ch.toUpperCase());

// Inverse (mirror of fieldNameToColumn in scraper/src/config/field-name-case.ts). `issues3y` cannot be told
// from `rank1Source`, so the digit columns the schema has are listed; the test checks them against the shared list.
export const DIGIT_AFTER_UNDERSCORE_COLUMNS = Object.freeze({
  ronwWeighted3y: 'ronw_weighted_3y',
  issues3y: 'issues_3y',
  lockIn50PercentDate: 'lock_in_50_percent_date',
});

export const fieldNameToColumn = (fieldName) =>
  DIGIT_AFTER_UNDERSCORE_COLUMNS[fieldName] ?? fieldName.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`);
