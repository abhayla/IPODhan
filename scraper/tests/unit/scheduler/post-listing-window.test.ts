import { describe, expect, it } from 'vitest';
import { CURRENT_QUOTE_WINDOW_DAYS } from '@ipodhan/shared/utils/current-quote';
import { POST_LISTING_WINDOW_DAYS } from '../../../src/scheduler/post-listing-price.js';

/** Requirement 10.7: readers mark a price "last" on the day the price job stops reading it. */
describe('one post-listing window', () => {
  it('is the same for the price job and the readers', () => {
    expect(CURRENT_QUOTE_WINDOW_DAYS).toBe(POST_LISTING_WINDOW_DAYS);
  });
});
