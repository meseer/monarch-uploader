import {
  ALL_SUB_KEY,
  isKnownSubKey,
  normalizeContractLabel,
  normalizeSubLabel,
  subKeyFor,
  subLabelFor,
} from '../../../src/integrations/ia/source/subAccounts';

describe('sub-account keys', () => {
  it('maps every English and French variant of Regular to one key', () => {
    ['Regular', 'Regular account', 'Régulières', 'Compte régulier', 'REGULAR ACCOUNT', 'regulier'].forEach((label) =>
      expect(subKeyFor(label)).toBe('regular'),
    );
  });

  it('maps every English and French variant of Employer to one key', () => {
    ['Employer', 'Employer account', 'Employeur', 'Compte employeur'].forEach((label) =>
      expect(subKeyFor(label)).toBe('employer'),
    );
  });

  it('gives the balance-table label and the export label the same key', () => {
    expect(subKeyFor('Régulières')).toBe(subKeyFor('Compte régulier'));
    expect(subKeyFor('Employer')).toBe(subKeyFor('Employer account'));
  });

  it('falls back to a slug for unknown labels and flags them as not language-stable', () => {
    expect(subKeyFor('Voluntary contributions')).toBe('voluntary-contributions');
    expect(isKnownSubKey('voluntary-contributions')).toBe(false);
    expect(isKnownSubKey('regular')).toBe(true);
    expect(isKnownSubKey('employer')).toBe(true);
  });

  it('uses "unknown" for an empty label and never collides with the no-split key', () => {
    expect(subKeyFor('')).toBe('unknown');
    expect(subKeyFor('   ')).not.toBe(ALL_SUB_KEY);
  });

  it('strips accents, case and filler words when normalizing', () => {
    expect(normalizeSubLabel('Compte  Régulier')).toBe('regulier');
    expect(normalizeSubLabel('Employer account')).toBe('employer');
  });

  it('labels known keys in English regardless of the portal language', () => {
    expect(subLabelFor('regular', 'Régulières')).toBe('Regular');
    expect(subLabelFor('employer', 'Employeur')).toBe('Employer');
    expect(subLabelFor('voluntary', ' Volontaire ')).toBe('Volontaire');
  });

  it('normalizes plan labels so names do not change with the language', () => {
    expect(normalizeContractLabel('REER')).toBe('RRSP');
    expect(normalizeContractLabel('RRSP')).toBe('RRSP');
    expect(normalizeContractLabel('CELI')).toBe('TFSA');
    expect(normalizeContractLabel(' Other plan ')).toBe('Other plan');
  });
});
