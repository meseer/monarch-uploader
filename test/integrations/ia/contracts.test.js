import {
  parseContractsFromLinks,
  parseContractsFromOverlay,
  parsePid,
} from '../../../src/integrations/ia/source/contracts';

describe('parsePid', () => {
  it('reads the person-level id from portal links', () => {
    expect(parsePid('<a href="/RCMWPV18/Participant/1234567/7654321/PART/10110/Solde">x</a>')).toBe('1234567');
    expect(parsePid('<a href="/rcmwpv18/participant/1234567/10105/TableauBord">x</a>')).toBe('1234567');
  });

  it('returns null for pages without portal links (signed out)', () => {
    expect(parsePid('<html>Sign in</html>')).toBeNull();
    expect(parsePid('')).toBeNull();
  });
});

describe('parseContractsFromOverlay', () => {
  const overlay = (...options) => `<div><select id="ddlContratrecus">${options.join('')}</select></div>`;

  it('reads contract number, type and label from the select', () => {
    const html = overlay('<option value="recuspopup-ajax-7654321-PART">RRSP</option>');
    expect(parseContractsFromOverlay(html)).toEqual([{ no: '7654321', type: 'PART', label: 'RRSP' }]);
  });

  it('reads several contracts and drops duplicates', () => {
    const html = overlay(
      '<option value="recuspopup-ajax-1111111-PART">RRSP</option>',
      '<option value="recuspopup-ajax-2222222-PART">TFSA</option>',
      '<option value="recuspopup-ajax-1111111-PART">RRSP</option>',
    );
    expect(parseContractsFromOverlay(html).map((c) => `${c.no}-${c.type}`)).toEqual(['1111111-PART', '2222222-PART']);
  });

  it('ignores options that do not end in -{no}-{type} and empty input', () => {
    expect(parseContractsFromOverlay(overlay('<option value="all">All</option>'))).toEqual([]);
    expect(parseContractsFromOverlay('')).toEqual([]);
    expect(parseContractsFromOverlay('<div>No select</div>')).toEqual([]);
  });

  it('falls back to the type code when an option has no text', () => {
    const html = overlay('<option value="recuspopup-ajax-7654321-PART"></option>');
    expect(parseContractsFromOverlay(html)[0].label).toBe('PART');
  });
});

describe('parseContractsFromLinks', () => {
  it('derives contracts from contract-level links and ignores person-level ones', () => {
    const html = `
      <a href="/RCMWPV18/Participant/1234567/10105/TableauBord">Dashboard</a>
      <a href="/RCMWPV18/Participant/1234567/7654321/PART/10110/Solde">Balance</a>
      <a href="/RCMWPV18/Participant/1234567/7654321/PART/10160/Transaction">Transactions</a>
      <a href="/RCMWPV18/Participant/1234567/9999999/PART/10110/Solde">Balance</a>`;
    expect(parseContractsFromLinks(html)).toEqual([
      { no: '7654321', type: 'PART', label: 'PART' },
      { no: '9999999', type: 'PART', label: 'PART' },
    ]);
  });

  it('returns an empty list when there are no contract links', () => {
    expect(parseContractsFromLinks('')).toEqual([]);
    expect(parseContractsFromLinks('<a href="/other">x</a>')).toEqual([]);
  });
});
