import { describe, expect, it } from 'vitest';
import { personNameShown } from './person-name';

describe('personNameShown', () => {
  it('keeps a real name', () => {
    expect(personNameShown('V. Aruna')).toBe('V. Aruna');
    expect(personNameShown('Mrs. Payal Jain')).toBe('Mrs. Payal Jain');
  });

  it('cuts the designation printed after the name', () => {
    expect(personNameShown('Vikram Singh. Company Secretary and Compliance Officer')).toBe('Vikram Singh');
  });

  it('shows nothing for running text or a company', () => {
    expect(personNameShown('Babu Rapheal Shares n the respective beneficiary account')).toBeNull();
    expect(personNameShown('Conceptia Technologies Limited')).toBeNull();
    expect(personNameShown(null)).toBeNull();
  });
});
