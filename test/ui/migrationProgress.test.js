import { createProgressList, sortByInstitution } from '../../src/ui/components/migrationProgress';

const one = (institution, name, transactions = 1200, last4) => ({
  account: { institution, name, transactions, ...(last4 ? { last4 } : {}) },
  copied: 0,
  isFinished: false,
});

describe('the accounts under way', () => {
  let progress;
  let list;
  const rows = () =>
    [...list.element.children].map((row) => [...row.children].map((x) => x.textContent).join('|') || row.textContent);
  const finish = (...indexes) => {
    for (const index of indexes) Object.assign(progress[index], { copied: 1200, isFinished: true });
    list.update();
  };

  beforeEach(() => {
    progress = [
      one('Maple', 'Chequing', 1200, '6612'),
      one('Maple', 'Savings'),
      one('Birch', 'Card'),
      one('Cedar', 'Loan'),
      one('Oak', 'TFSA'),
      one('Pine', 'RRSP'),
    ];
    list = createProgressList(progress);
    document.body.replaceChildren(list.element);
    list.update();
  });

  it('opens the institution under way, names two more, and folds the others', () => {
    expect(rows()).toEqual([
      'Now',
      '|Maple|1 of 2 accounts',
      '|Chequing *6612|0 of 1,200',
      '|Savings|1,200',
      'Next',
      '|Birch|1 account, 1,200',
      '|Cedar|1 account, 1,200',
      '|2 more institutions▼|2 accounts, 2,400',
    ]);
  });

  it('counts within the account, and goes on to the next one', () => {
    progress[0].copied = 300;
    list.update();
    expect(document.getElementById('migration-current').textContent).toBe('Chequing *6612300 of 1,200');
    finish(0);
    expect(rows().slice(1, 4)).toEqual(['|Maple|2 of 2 accounts', '|Chequing *6612|1,200', '|Savings|0 of 1,200']);
  });

  it('folds what is done, and opens it again', () => {
    finish(0, 1, 2);
    expect(rows().slice(-2)).toEqual(['Done', '|2 institutions▼|3 accounts, 3,600']);
    document.getElementById('migration-done').click();
    expect(rows().slice(-2)).toEqual(['|Maple|2 accounts, 2,400', '|Birch|1 account, 1,200']);
    expect(document.activeElement.id).toBe('migration-done');
    expect(document.activeElement.getAttribute('aria-expanded')).toBe('true');
    document.getElementById('migration-done').click();
    expect(rows().at(-1)).toBe('|2 institutions▼|3 accounts, 3,600');
  });

  it('scrolls only to a row that would be out of sight', () => {
    const { element } = list;
    Object.defineProperty(element, 'clientHeight', { value: 300 });
    let top = 100;
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function get() {
      return this.id === 'migration-current' ? top : 0;
    });
    finish(0);
    expect(element.scrollTop).toBe(0);
    top = 280;
    finish(1);
    expect(element.scrollTop).toBe(130);
    vi.restoreAllMocks();
  });

  it('has everything folded at the end', () => {
    finish(0, 1, 2, 3, 4, 5);
    expect(rows()).toEqual(['Done', '|5 institutions▼|6 accounts, 7,200']);
  });

  it('puts accounts of one institution together, in the order they came', () => {
    const mixed = [
      ['A', 1],
      ['B', 2],
      ['A', 3],
      ['C', 4],
      ['B', 5],
    ].map(([institution, id]) => ({ institution, id }));
    expect(sortByInstitution(mixed).map(({ id }) => id)).toEqual([1, 3, 2, 5, 4]);
  });
});
