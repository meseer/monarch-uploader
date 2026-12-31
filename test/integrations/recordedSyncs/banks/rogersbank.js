import { installRogersBankNetworkHooks } from '../../../../src/integrations/rogersbank/source/credentialCapture';
import { ACCOUNT_DETAIL_URL, ACCOUNT_ID, installFakeXhr, sendPageXhr } from '../../../helpers/rogersBankPage';

const activity = (date, amount, merchant, over = {}) => ({
  date,
  activityStatus: 'APPROVED',
  activityType: 'TRANS',
  activityClassification: 'PURCHASE',
  activityCategory: 'PURCHASE',
  referenceNumber: `REF${date.replaceAll('-', '')}`,
  amount: { value: String(amount), currency: 'CAD' },
  merchant: { name: merchant, categoryCode: '5411', categoryDescription: 'Groceries' },
  cardNumber: '************1234',
  name: { nameOnCard: 'SAM MAPLE' },
  ...over,
});
const pending = (time, ...rest) => {
  const { referenceNumber: _none, ...row } = activity(time.slice(0, 10), ...rest);
  return { ...row, activityStatus: 'PENDING', activityId: btoa(`DT|${time}`) };
};

/** Newest first, as Rogers has them */
const listOn = ({ index }) => [
  ...(index === 0
    ? [pending('2026-03-05T12:00:00-05:00', 20, 'EXAMPLE BAKERY')]
    : [
        pending('2026-03-09T12:00:00-04:00', 7.5, 'EXAMPLE CINEMA'),
        activity('2026-03-08', 60, 'EXAMPLE HOTEL', {
          foreign: {
            originalAmount: { value: '43.00', currency: 'USD' },
            conversionMarkupRate: 1.3953,
            exchangeFee: { value: '1.50', currency: 'CAD' },
          },
        }),
        activity('2026-03-05', 20, 'EXAMPLE BAKERY'),
      ]),
  activity('2026-03-02', -150, 'PAYMENT RECEIVED', { activityType: 'PAYMENT', activityClassification: 'PAYMENT' }),
  activity('2026-02-27', 3.25, 'EXAMPLE PARKING', { activityClassification: 'FEES' }),
  activity('2026-02-10', 42.1, 'EXAMPLE GROCER'),
  activity('2026-01-20', 107.9, 'EXAMPLE GARAGE'),
];

export default {
  id: 'rogersbank',
  accountId: ACCOUNT_ID,
  setUp() {
    installFakeXhr();
    installRogersBankNetworkHooks();
    sendPageXhr(ACCOUNT_DETAIL_URL);
  },
  describe: ({ path, query }) => ({
    what: path.split('/').at(-1),
    how: query.fromDate && `${query.fromDate} to ${query.toDate}`,
  }),
  answer({ path, query }, day) {
    if (path.endsWith('/detail')) {
      return {
        statusCode: '200',
        accountDetail: {
          currentBalance: { value: day.index === 0 ? '3.25' : '90.75' },
          creditLimit: { value: '5000' },
          openedDate: '2026-01-10',
        },
      };
    }
    const activities = listOn(day).filter(({ date }) => date >= query.fromDate && date <= query.toDate);
    return { activitySummary: { totalCount: activities.length, activities } };
  },
};
