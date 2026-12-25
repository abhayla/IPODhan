import { describe, it, expect } from 'vitest';
import { PRODUCTION_PROVEN_SWITCHES, SLOT_DECIDED_SWITCHES, switchOn } from './slot-switches';

describe('OD-302: document-field switches decided by the deploy slot', () => {
  const stillStagingOnly = SLOT_DECIDED_SWITCHES.filter(
    (name) => !(PRODUCTION_PROVEN_SWITCHES as readonly string[]).includes(name)
  );

  it.each(stillStagingOnly)('%s is on in staging and off in production and an unknown slot', (name) => {
    expect(switchOn(name, { DEPLOY_SLOT: 'staging' })).toBe(true);
    expect(switchOn(name, { DEPLOY_SLOT: 'prod' })).toBe(false);
    expect(switchOn(name, { DEPLOY_SLOT: 'qa' })).toBe(false);
    expect(switchOn(name, {})).toBe(false);
  });

  it.each([
    'ENABLE_IPO_SHARE_COUNTS', 'ENABLE_IPO_SELLING_SHAREHOLDERS', 'ENABLE_IPO_MAX_APPLICANTS',
    'ENABLE_DOC_STRENGTHS', 'ENABLE_IPO_STRENGTHS', 'ENABLE_DOC_OBJECTS_QUOTED',
    'ENABLE_DOC_ISSUE_SIZE_SHARES', 'ENABLE_DOC_SHARE_COUNTS', 'ENABLE_DOC_SELLING_SHAREHOLDERS',
  ])(
    '%s is proven, so it is on in production too, off with no known slot, and "false" switches it off',
    (name) => {
      expect(switchOn(name, { DEPLOY_SLOT: 'staging' })).toBe(true);
      expect(switchOn(name, { DEPLOY_SLOT: 'prod' })).toBe(true);
      expect(switchOn(name, { DEPLOY_SLOT: 'qa' })).toBe(false);
      expect(switchOn(name, {})).toBe(false);
      expect(switchOn(name, { DEPLOY_SLOT: 'prod', [name]: 'false' })).toBe(false);
      expect(switchOn(name, { DEPLOY_SLOT: 'prod', [name]: '' })).toBe(false);
    }
  );

  it('lets an explicit server setting win over the slot, and fails closed on an empty one', () => {
    expect(switchOn('ENABLE_DOC_ABOUT', { DEPLOY_SLOT: 'staging', ENABLE_DOC_ABOUT: 'false' })).toBe(false);
    expect(switchOn('ENABLE_DOC_ABOUT', { DEPLOY_SLOT: 'prod', ENABLE_DOC_ABOUT: 'true' })).toBe(true);
    expect(switchOn('ENABLE_DOC_ABOUT', { DEPLOY_SLOT: 'staging', ENABLE_DOC_ABOUT: '' })).toBe(false);
  });

  it.each(['ENABLE_DOC_EMPLOYEE_DISCOUNT', 'ENABLE_SECOND_SITE_HOLD'])(
    '%s stays off in staging unless set to exactly "true"',
    (name) => {
      expect(switchOn(name, { DEPLOY_SLOT: 'staging' })).toBe(false);
      expect(switchOn(name, { [name]: '1' })).toBe(false);
      expect(switchOn(name, { [name]: 'true' })).toBe(true);
    }
  );

  it('OD-335: the document financial tables are on in production, and a server false still wins', () => {
    expect(switchOn('ENABLE_DOCUMENT_FINANCIAL_TABLES', { DEPLOY_SLOT: 'prod' })).toBe(true);
    expect(switchOn('ENABLE_DOCUMENT_FINANCIAL_TABLES', { DEPLOY_SLOT: 'prod', ENABLE_DOCUMENT_FINANCIAL_TABLES: 'false' })).toBe(false);
  });

  it.each(['ENABLE_SHAREHOLDING_BLOCK'])(
    'OD-318: %s is on in staging and still off in production',
    (name) => {
      expect(switchOn(name, { DEPLOY_SLOT: 'staging' })).toBe(true);
      expect(switchOn(name, { DEPLOY_SLOT: 'prod' })).toBe(false);
    }
  );
});
