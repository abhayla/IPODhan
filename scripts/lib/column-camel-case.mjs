// Mirror of columnToCamelCase in packages/shared/src/utils/duplicate-ipo-merge.ts: the underscore before a
// digit is dropped too (ronw_weighted_3y -> ronwWeighted3y). Detection scripts import this one copy;
// scripts/tests/column-camel-case.test.mjs fails if the shared rule changes and this one does not.
export const columnToCamelCase = (column) => column.replace(/_([a-z0-9])/g, (_m, ch) => ch.toUpperCase());
