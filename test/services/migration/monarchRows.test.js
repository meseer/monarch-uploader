import { toMonarchRow } from '../../../src/services/migration/monarchRows';
import { monarchRow } from '../../helpers/monarchHistory';

const CAD = { type: 'chequing', currency: 'CAD' };
const USD = { type: 'chequing', currency: 'USD' };
const carriedOf = (over) => toMonarchRow(monarchRow('t', over), CAD).row.carried;

describe('one transaction of Monarch', () => {
  it('has the wording of the bank, and the name that Monarch made of it', () => {
    expect(toMonarchRow(monarchRow('t'), CAD)).toEqual({
      row: {
        id: 't',
        idFrom: 'bank',
        status: 'posted',
        date: '2026-03-02',
        kind: 'other',
        amount: { amount: '-12.5', currency: 'CAD' },
        description: 'BISTRO 12',
        party: { name: 'Bistro' },
        carried: { from: 'monarch' },
      },
    });
    const bare = monarchRow('t', { plaidName: null, merchant: null, pending: true });
    expect(toMonarchRow(bare, USD).row).toMatchObject({ description: 'Transaction', status: 'pending' });
  });

  it('brings everything along that the user made of it', () => {
    expect(
      carriedOf({
        category: { id: '11', name: 'Restaurants', icon: '🍽', group: { name: 'Food', type: 'expense' } },
        tags: [
          { id: '1', name: 'Trip', color: '#FF0000' },
          { id: '2', name: 'Work', color: 'red' },
          { id: '3', name: ' ', color: null },
        ],
        notes: ' With Kim\nsecond line ',
        hideFromReports: true,
        needsReview: true,
        isRecurring: true,
        goal: { id: 'g', name: 'House' },
        ownedByUser: { displayName: 'Alex' },
        ownershipOverriddenAt: '2026-01-01',
        attachments: [{ id: 'f' }, { id: 'g' }],
      }),
    ).toEqual({
      from: 'monarch',
      category: { id: '11', name: 'Restaurants', group: 'Food', type: 'expense', icon: '🍽' },
      tags: [
        { id: '1', name: 'Trip', color: '#ff0000' },
        { id: '2', name: 'Work' },
      ],
      notes: 'With Kim\nsecond line',
      hidden: true,
      needsReview: true,
      recurring: true,
      goal: 'House',
      member: 'Alex',
      attachments: 2,
    });
    expect(carriedOf({ savingsGoalEvent: { goal: { id: 'g', name: 'Car' } }, hiddenByAccount: true })).toEqual({
      from: 'monarch',
      hidden: true,
      goal: 'Car',
    });
    expect(carriedOf({ ownedByUser: { displayName: 'Alex' } })).not.toHaveProperty('member');
  });

  it('says which transaction a part of a split belongs to', () => {
    expect(carriedOf({ isSplitTransaction: true, originalTransaction: { id: 'whole' } }).partOf).toBe('whole');
    expect(carriedOf({ originalTransaction: { id: 'whole' } })).not.toHaveProperty('partOf');
  });

  it.each([
    ['transfer', -5, 'transfer'],
    ['expense', -5, 'purchase'],
    ['expense', 5, 'refund'],
    ['income', 5, 'other'],
  ])('knows from the category what it is: %s of %d', (type, amount, kind) => {
    const category = { id: '1', name: 'X', icon: null, group: { name: 'G', type } };
    expect(toMonarchRow(monarchRow('t', { amount, category }), CAD).row.kind).toBe(kind);
  });

  it('tells what is missing', () => {
    expect(toMonarchRow(monarchRow('t', { amount: null }), CAD)).toEqual({
      skipped: { description: 'BISTRO 12', reason: 'It has no date or amount.' },
    });
    const long = toMonarchRow(monarchRow('t', { notes: 'x'.repeat(20_001) }), CAD);
    expect(long.row.carried.notes).toHaveLength(20_000);
    expect(long.skipped.reason).toContain('too long');
  });
});
