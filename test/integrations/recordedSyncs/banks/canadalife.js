import {
  buildActivityReportResponse,
  buildPlanSelectionResponse,
  buildSponsorInfoResponse,
  DPSP_AGREEMENT_ID,
} from '../../canadalife/fixtures';
import { signIn } from '../../canadalife/harness';

const row = (date, Amount, over = {}) => ({
  InvestmentVehicleAndAccountLongName: 'Example Equity Index-Employer',
  IsStockFund: false,
  Date: `${date}T00:00:00`,
  Activity: 'New contribution',
  Amount,
  InterestRateOrUnitPrice: 200,
  Units: Amount / 200,
  ...over,
});
const AWAITING = { Activity: 'New contribution  - awaiting investment', InterestRateOrUnitPrice: null, Units: null };
const listOn = ({ index }) => [
  row('2026-01-20', 100),
  row('2026-02-10', 110),
  row('2026-02-27', 120),
  ...(index === 0 ? [row('2026-03-05', 130, AWAITING)] : [row('2026-03-05', 130), row('2026-03-09', 140, AWAITING)]),
];

const readAction = (body) => JSON.parse(new URLSearchParams(body).get('message')).actions[0].params;

export default {
  id: 'canadalife',
  accountId: DPSP_AGREEMENT_ID,
  setUp: () => signIn(),
  describe({ body }) {
    const { method, params = {} } = readAction(body);
    if (!params.startDate) return { what: method };
    const { startDate, endDate } = params;
    // The balance of a day is the report of that day alone
    return startDate === endDate
      ? { what: `${method} of ${startDate}` }
      : { what: `${method} of a time`, how: `${startDate} to ${endDate}` };
  },
  answer({ body }, day) {
    const { method, params } = readAction(body);
    if (method === 'getSponsorInfo') return buildSponsorInfoResponse();
    if (method === 'getPlanSelectionScreenData') return buildPlanSelectionResponse();
    const { startDate, endDate } = params;
    const worth = 1000 + Number(endDate.slice(5).replace('-', ''));
    return buildActivityReportResponse({
      openingBalance: worth - 1,
      closingBalance: worth,
      activities: listOn(day).filter(
        ({ Date: date }) => date.slice(0, 10) >= startDate && date.slice(0, 10) <= endDate,
      ),
    });
  },
};
