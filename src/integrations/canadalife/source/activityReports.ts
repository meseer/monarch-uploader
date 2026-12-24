/**
 * Canada Life activity reports (balances + transactions for a date range).
 *
 * As of 2026 this is served by `MclawGrsaActivityPlansController`. The retired
 * Vlocity route (`grsa_GetActivityReportsByPlanCode`) now fails with
 * `System.LicenseException`.
 *
 * The response `Summary` and `Activities` shapes are unchanged from the Vlocity
 * era; only their location in the envelope moved
 * (`IPResult.*` → `activityReportMap.data.*`). Keeping the activity field names
 * intact is important: transaction IDs are hashes of
 * them, so renaming any would orphan every previously uploaded transaction.
 *
 * @module integrations/canadalife/source/activityReports
 */

import { debugLog } from '../../../core/utils';
import { CanadaLifeApiError } from './errors';
import { buildApexActionPayload, makeAuraApiCall } from './auraClient';
import type { ActivityReport, CanadaLifeActivity } from './types';

/** Apex controller serving the plan selection + activity report screens */
const PLANS_CONTROLLER = 'MclawGrsaActivityPlansController';

/** Language code sent with activity report requests */
const LANGUAGE = 'en';

/** Matches the "Value of this plan on <date>" opening-balance row */
const OPENING_BALANCE_DESCRIPTION = 'value of this plan on';

/** Report summary as returned by Canada Life */
interface ReportSummary {
  Total?: { Value?: number; Description?: string };
  Details?: Array<{ Description?: string; Value?: number }>;
}

/**
 * Locate the report body within the response envelope.
 *
 * Supports the current shape (`activityReportMap.data`) and the retired Vlocity
 * shape (`IPResult`).
 *
 * @param responseData - Unwrapped response payload
 * @returns Report body containing `Summary` and optionally `Activities`
 * @throws `CanadaLifeApiError` if neither shape is present
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function extractReportBody(responseData: any): Record<string, unknown> {
  const current = responseData?.activityReportMap?.data;
  if (current) {
    return current;
  }

  // Backward compatibility with the retired Vlocity response shape
  if (responseData?.IPResult) {
    return responseData.IPResult;
  }

  throw new CanadaLifeApiError(
    'No activity report data found in Canada Life API response',
    responseData,
  );
}

/**
 * Extract the closing balance (the plan's value at the end of the range).
 * @param summary - Report summary block
 * @returns Closing balance
 * @throws If the value is absent or non-numeric
 */
function extractClosingBalance(summary: ReportSummary): number {
  const closingBalance = summary.Total?.Value;

  if (typeof closingBalance !== 'number') {
    throw new Error('Could not extract closing balance from API response');
  }

  return closingBalance;
}

/**
 * Extract the opening balance (the plan's value at the start of the range).
 *
 * Prefers the "Value of this plan on <date>" row; falls back to the first
 * detail row, which is where Canada Life has always placed it.
 *
 * @param summary - Report summary block
 * @returns Opening balance
 * @throws If no numeric opening balance can be found
 */
function extractOpeningBalance(summary: ReportSummary): number {
  const details = Array.isArray(summary.Details) ? summary.Details : [];

  const openingEntry = details.find(
    (detail) => typeof detail.Description === 'string'
      && detail.Description.toLowerCase().includes(OPENING_BALANCE_DESCRIPTION),
  );

  if (openingEntry && typeof openingEntry.Value === 'number') {
    return openingEntry.Value;
  }

  const firstDetail = details[0];
  if (firstDetail && typeof firstDetail.Value === 'number') {
    debugLog('Using first Details entry as opening balance (pattern match failed)');
    return firstDetail.Value;
  }

  throw new Error('Could not extract opening balance from API response');
}

/**
 * Load a plan's value and activities over a date range.
 *
 * Canada Life rejects ranges longer than one calendar year; `fetchActivities`
 * splits longer ones.
 *
 * @param agreementId - Plan ID
 * @param startDate - First day, `YYYY-MM-DD`
 * @param endDate - Last day, `YYYY-MM-DD`
 * @param signal - Aborts the request
 * @returns Opening and closing balance, and the activities in the range
 */
export async function loadActivityReport(
  agreementId: string,
  startDate: string,
  endDate: string,
  signal?: AbortSignal,
): Promise<ActivityReport> {
  const payload = buildApexActionPayload({
    id: '180;a',
    classname: PLANS_CONTROLLER,
    method: 'getActivityReportByPlanCode',
    params: { language: LANGUAGE, agreementId, startDate, endDate },
  });
  const reportBody = extractReportBody(await makeAuraApiCall(payload, { signal }));
  const summary = reportBody.Summary as ReportSummary | undefined;
  if (!summary) {
    throw new CanadaLifeApiError('No Summary found in Canada Life activity report response', null);
  }

  return {
    openingBalance: extractOpeningBalance(summary),
    closingBalance: extractClosingBalance(summary),
    activities: (reportBody.Activities || []) as CanadaLifeActivity[],
  };
}
