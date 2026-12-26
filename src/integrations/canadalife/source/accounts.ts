/**
 * Canada Life sponsor and plan loading.
 *
 * @module integrations/canadalife/source/accounts
 */

import { CanadaLifeApiError } from './errors';
import { buildApexActionPayload, makeAuraApiCall } from './auraClient';
import type { CanadaLifeAccount, CanadaLifePlan, SponsorInfo } from './types';

/**
 * Read the sponsor the login is on.
 *
 * `GRS_ParticId__c`, which the plan list is requested with, is missing for a
 * sponsor without savings plans, e.g. after a group plan moved to NextSteps.
 * That is a valid answer, not an error.
 *
 * @throws `CanadaLifeApiError` when the response names no sponsor (signed out)
 */
export async function fetchSponsorInfo(): Promise<SponsorInfo> {
  // The method takes no arguments: `params` must be left out entirely
  const response = await makeAuraApiCall(
    buildApexActionPayload({
      id: '99;a',
      classname: 'IMSCommunityHelperSfiLwc',
      method: 'getSponsorInfo',
    }),
  );

  const sponsor = response?.getSponsorInfo;
  if (!sponsor?.GRS_ParticId__c && !sponsor?.SponsorId__c && !sponsor?.Id && !sponsor?.User__c) {
    throw new CanadaLifeApiError(
      'Canada Life did not say whose plans to load. Please make sure you are signed in.',
      null,
    );
  }

  return {
    adminSystemId: sponsor.GRS_ParticId__c || null,
    sponsorName: sponsor.User_Sponsor_Name__c || '',
    isMultiSponsor: Boolean(sponsor.isMultiSponsor__c),
    hasSavingsPlans: Boolean(sponsor.GRS_ParticId__c),
  };
}

/** The sponsor's savings plans; empty when it has none. */
export async function fetchAccounts(sponsor: SponsorInfo): Promise<CanadaLifeAccount[]> {
  if (!sponsor.adminSystemId) return [];

  const data = await makeAuraApiCall(
    buildApexActionPayload({
      id: '141;a',
      classname: 'MclawGrsaActivityPlansController',
      method: 'getPlanSelectionScreenData',
      params: { adminSystemId: sponsor.adminSystemId, language: 'en' },
    }),
  );

  // `IPResult.MemberPlans` is the shape of the retired controllers
  const plans = data?.plansList ?? data?.IPResult?.MemberPlans;
  if (!Array.isArray(plans)) {
    throw new CanadaLifeApiError('No plans found in Canada Life API response', null);
  }
  return (plans as CanadaLifePlan[]).map((plan) => ({
    ...plan,
    accountId: plan.agreementId,
    displayName: plan.LongNameEnglish || plan.EnglishShortName || plan.agreementId,
  }));
}
