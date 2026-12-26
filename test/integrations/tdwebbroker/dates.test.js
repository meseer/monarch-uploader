import {
  addDays,
  earliestActivityDate,
  easternOffset,
  tdDate,
  toTdTimestamp,
} from '../../../src/integrations/tdwebbroker/source/dates';

describe('tdwebbroker dates', () => {
  it('keeps the written date of a TD timestamp', () => {
    expect(tdDate('2026-01-15T00:00:00-0500')).toBe('2026-01-15');
    expect(tdDate('2026-07-01')).toBe('2026-07-01');
    expect(tdDate('')).toBeNull();
    expect(tdDate(undefined)).toBeNull();
    expect(tdDate(20260115)).toBeNull();
  });

  it('uses the Eastern offset of the day', () => {
    expect(easternOffset('2026-01-15')).toBe('-0500');
    expect(easternOffset('2026-07-15')).toBe('-0400');
    expect(toTdTimestamp('2026-01-15')).toBe('2026-01-15T00:00:00-0500');
    expect(toTdTimestamp('2026-07-15', true)).toBe('2026-07-15T23:59:59-0400');
  });

  it('does calendar arithmetic and the two-year activity limit', () => {
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(earliestActivityDate('2026-12-11')).toBe('2024-12-12');
    expect(earliestActivityDate('2028-02-29')).toBe('2026-03-02');
  });
});
