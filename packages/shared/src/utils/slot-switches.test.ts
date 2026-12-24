import { describe, it, expect } from 'vitest';
import { SLOT_DECIDED_SWITCHES, switchOn } from './slot-switches';

describe('OD-302: document-field switches decided by the deploy slot', () => {
  it.each(SLOT_DECIDED_SWITCHES)('%s is on in staging and off in production and an unknown slot', (name) => {
    expect(switchOn(name, { DEPLOY_SLOT: 'staging' })).toBe(true);
    expect(switchOn(name, { DEPLOY_SLOT: 'prod' })).toBe(false);
    expect(switchOn(name, { DEPLOY_SLOT: 'qa' })).toBe(false);
    expect(switchOn(name, {})).toBe(false);
  });

  it('lets an explicit server setting win over the slot, and fails closed on an empty one', () => {
    expect(switchOn('ENABLE_DOC_ABOUT', { DEPLOY_SLOT: 'staging', ENABLE_DOC_ABOUT: 'false' })).toBe(false);
    expect(switchOn('ENABLE_DOC_ABOUT', { DEPLOY_SLOT: 'prod', ENABLE_DOC_ABOUT: 'true' })).toBe(true);
    expect(switchOn('ENABLE_DOC_ABOUT', { DEPLOY_SLOT: 'staging', ENABLE_DOC_ABOUT: '' })).toBe(false);
  });

  it.each(['ENABLE_DOC_ISSUE_SIZE_SHARES', 'ENABLE_DOC_EMPLOYEE_DISCOUNT', 'ENABLE_SHAREHOLDING_BLOCK', 'ENABLE_DOCUMENT_FINANCIAL_TABLES', 'ENABLE_SECOND_SITE_HOLD'])(
    '%s stays off in staging unless set to exactly "true"',
    (name) => {
      expect(switchOn(name, { DEPLOY_SLOT: 'staging' })).toBe(false);
      expect(switchOn(name, { [name]: '1' })).toBe(false);
      expect(switchOn(name, { [name]: 'true' })).toBe(true);
    }
  );
});
