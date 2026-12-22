// Write-path contract (designlog D25, D35, D36): every rejection carries one of these codes.
// Field-rule codes (dates, price, size...) are added with the validators in a later PR.
export const WRITE_PATH_ERROR_CODES = [
  // field cell (D36)
  'STATUS_UNKNOWN',
  'NON_STATED_HAS_VALUE',
  'STATED_VALUE_MISSING',
  'STATED_QUOTE_MISSING',
  'STATED_LOCATION_MISSING',
  'VALUE_NOT_IN_QUOTE',
  // web/API value (D48): URL + fetch time replace quote + page
  'WEB_URL_MISSING',
  'WEB_FETCH_TIME_MISSING',
  'FAILED_CODE_MISSING',
  // source row layer 1 (D35)
  'SOURCE_IPO_UNMATCHED',
  'SOURCE_TYPE_UNKNOWN',
  'SOURCE_LINK_MISSING',
  'SOURCE_DATE_MISSING',
  'SOURCE_FINGERPRINT_MISSING',
  'SOURCE_READ_TIME_MISSING',
  'SOURCE_SHAPE_INVALID',
  // field names outside the rankable vocabulary (isRankableField)
  'UNKNOWN_FIELD',
  // new page fields: contract shape (D55) and write check (D53)
  'CONTRACT_SHAPE',
  'WRITE_CHECK',
] as const;

export type WritePathErrorCode = (typeof WRITE_PATH_ERROR_CODES)[number];

export interface WritePathIssue {
  code: WritePathErrorCode;
  /** Field name for a field-level issue, undefined for a row-level issue. */
  field?: string;
  message: string;
}
