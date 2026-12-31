import { buildWorkbook, contributionRows, EN_HEADER } from '../../ia/helpers/xlsxFixture';

const NO = '7654321';
const page = (text) => ({ as: { status: 200, text } });
const file = (rows) => {
  const zip = buildWorkbook([EN_HEADER, ...rows]);
  return { as: { status: 200, text: '', response: new Uint8Array(zip) } };
};

export default {
  id: 'ia',
  accountId: `${NO}-PART-regular`,
  describe: ({ path, query }) => ({
    what: path.replace(/^.*\/(PART|0|participant)\//, ''),
    how: query.dateDebut && `${query.dateDebut} to ${query.dateFin}`,
  }),
  answer({ path, query }, { index }) {
    if (path.endsWith('/participant/acces')) {
      return page(`<a href="/RCMWPV18/Participant/1234567/${NO}/PART/10110/Solde">Balance</a>`);
    }
    if (path.endsWith('/OverlayRecuImpot')) {
      return page(`<select id="ddlContratrecus"><option value="recuspopup-ajax-${NO}-PART">RRSP</option></select>`);
    }
    if (path.endsWith('/Solde')) {
      const [regular, employer] = index === 0 ? ['$305.00', '$205.00'] : ['$410.00', '$310.00'];
      return page(
        `<div class="reerContainer"><div class="right"><table><tr class="lastLine"><td>Balance</td><td class="last-child">$720.00</td></tr></table></div></div>` +
          `<table class="tableBlock"><thead><tr><th>T</th><th>B</th></tr></thead><tbody>` +
          `<tr><td>Regular</td><td>${regular}</td></tr><tr><td>Employer</td><td>${employer}</td></tr></tbody></table>`,
      );
    }
    if (path.endsWith('/10162/Transaction')) {
      return page(
        '<select id="anneeDebutJ"><option value="2025">2025</option><option value="2026">2026</option></select>',
      );
    }
    const dates = ['2026-01-20', '2026-02-10', '2026-02-27', ...(index === 0 ? [] : ['2026-03-09'])];
    return file(
      dates
        .filter((date) => date >= query.dateDebut && date <= query.dateFin)
        .flatMap((date) => [...contributionRows(date, 'Regular'), ...contributionRows(date, 'Employer')]),
    );
  },
};
