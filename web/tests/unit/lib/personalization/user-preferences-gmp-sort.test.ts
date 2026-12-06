/**
 * OD-172: a profile saved before the GMP removal may hold defaultSort 'gmp'. It must
 * still parse, with the sort falling back to score, and keep the reader's other choices.
 */
import { describe, it, expect } from 'vitest';
import { UserPreferencesSchema } from '@/lib/personalization/user-profile';

describe('UserPreferencesSchema defaultSort fallback', () => {
  it('maps a saved GMP sort to score and keeps the rest of the profile', () => {
    const parsed = UserPreferencesSchema.parse({ defaultSort: 'gmp', cardLayout: 'compact' });
    expect(parsed.defaultSort).toBe('score');
    expect(parsed.cardLayout).toBe('compact');
  });

  it('keeps a still-valid sort as saved', () => {
    expect(UserPreferencesSchema.parse({ defaultSort: 'date' }).defaultSort).toBe('date');
  });
});
