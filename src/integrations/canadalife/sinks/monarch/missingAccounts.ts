/**
 * What to tell the user about plans Canada Life no longer lists.
 *
 * Only the user can say whether such a plan is closed: it may have moved to a
 * NextSteps plan, or belong to another sponsor of the same login.
 *
 * @module integrations/canadalife/sinks/monarch/missingAccounts
 */

import { getTodayLocal } from '../../../../core/utils';
import accountService from '../../../../services/common/accountService';
import type { MissingAccountsPrompt } from '../../../types';
import type { CanadaLifeAccount, SponsorInfo } from '../../source/types';

function isNextSteps(sponsor: SponsorInfo): boolean {
  return sponsor.sponsorName.toUpperCase().includes('NEXTSTEP');
}

function describe(sponsor: SponsorInfo): string {
  if (!sponsor.hasSavingsPlans) {
    return (
      `No active savings plans were found under ${sponsor.sponsorName || 'your current Canada Life sponsor'}. ` +
      'These accounts may have been closed or transferred (for example, to a NextSteps plan).'
    );
  }
  if (isNextSteps(sponsor)) {
    return (
      `The following previously synced accounts were not found under ${sponsor.sponsorName}. ` +
      'They may have been closed when transferred to your NextSteps plan.'
    );
  }
  return 'The following previously synced accounts were not returned by Canada Life and may have been closed.';
}

/** Closure date to start from: the day the plan that likely replaced them was opened, or today. */
function suggestClosedDate(sponsor: SponsorInfo, listed: CanadaLifeAccount[]) {
  const opened = listed
    .map((account) => ({ account, date: account.EnrollmentDate?.slice(0, 10) || '' }))
    .filter(({ date }) => date)
    .sort((a, b) => b.date.localeCompare(a.date));
  const neverSynced = opened.filter(
    ({ account }) => !accountService.getAccountData('canadalife', account.accountId)?.lastSyncDate,
  );
  const newest = neverSynced[0] ?? (isNextSteps(sponsor) ? opened[0] : undefined);

  if (!newest) {
    return {
      defaultClosedDate: getTodayLocal(),
      closedDateHint:
        'Please confirm or adjust the closure date (for a NextSteps transfer, use the date the new NextSteps account opened).',
    };
  }
  const name = newest.account.EnglishShortName || newest.account.displayName;
  return {
    defaultClosedDate: newest.date,
    closedDateHint: `Pre-filled from ${name}'s opening date (${newest.date}) — please confirm or adjust.`,
  };
}

export function buildMissingAccountsPrompt(sponsor: SponsorInfo, listed: CanadaLifeAccount[]): MissingAccountsPrompt {
  return {
    title: 'Closed or Transferred Canada Life Accounts Detected',
    description: describe(sponsor),
    note: sponsor.isMultiSponsor
      ? 'Note: Your Canada Life login has multiple sponsors. Uncheck any account that is still active under another sponsor, or click "Skip for Now".'
      : undefined,
    ...suggestClosedDate(sponsor, listed),
  };
}
