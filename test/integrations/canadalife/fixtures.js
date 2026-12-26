/**
 * Canada Life API response fixtures.
 *
 * The structure is the one the member portal returns; every ID, name, date and
 * amount is invented.
 */

/** Participant ID (`GRS_ParticId__c`) sent as `adminSystemId` */
export const ADMIN_SYSTEM_ID = 'ENC_EXAMPLE_PARTICIPANT';

/** Framework version UID echoed back by the server in `context.fwuid` */
export const SERVER_FWUID = 'example-server-fwuid';

/** Agreement ids of the two plans */
export const DPSP_AGREEMENT_ID = 'ENC_EXAMPLE_DPSP';
export const RRSP_AGREEMENT_ID = 'ENC_EXAMPLE_RRSP';

/**
 * The `context` block every Aura response carries.
 * @returns Context object including the server's authoritative fwuid
 */
export function buildResponseContext() {
  return {
    mode: 'PROD',
    app: 'siteforce:communityApp',
    contextPath: '/s/sfsites',
    pathPrefix: '',
    fwuid: SERVER_FWUID,
    mlr: 1,
    uad: 1,
    coos: 1,
    loaded: { 'APPLICATION@markup://siteforce:communityApp': '1_example' },
    rns: ['vlocity_ins'],
  };
}

/**
 * Wrap a nested payload in the Aura action envelope.
 *
 * The current Mclaw controllers return `returnValue.returnValue` as a plain
 * object (the retired Vlocity ones returned a JSON string).
 *
 * @param {Object} nested - Inner payload
 * @param {string} id - Aura action id
 * @returns {Object} Full Aura response body
 */
export function wrapAuraSuccess(nested, id = '141;a') {
  return {
    actions: [
      {
        id,
        state: 'SUCCESS',
        returnValue: { returnValue: nested, cacheable: false },
        error: [],
      },
    ],
    context: buildResponseContext(),
  };
}

/**
 * Build a failing Aura action envelope.
 * @param {Object} options - Error details
 * @param {string} options.exceptionType - Apex exception type
 * @param {string} options.message - Apex exception message
 * @param {string} options.id - Aura action id
 * @param {boolean} options.includeCoose - Append a COOSE warning action
 * @returns {Object} Full Aura response body with a failed action
 */
export function wrapAuraError({ exceptionType, message, id = '113;a', includeCoose = false } = {}) {
  const actions = [
    {
      id,
      state: 'ERROR',
      returnValue: { cacheable: false },
      error: [
        {
          exceptionType,
          isUserDefinedException: false,
          message,
        },
      ],
    },
  ];

  if (includeCoose) {
    actions.push({
      id: 'COOSE',
      state: 'warning',
      coos:
        'This page has changes since the last refresh. To get the latest updates, ' +
        'save your work and finish your conversations before refreshing the page.',
    });
  }

  return { actions, context: buildResponseContext() };
}

/**
 * A `System.LicenseException` that broke the integration: the Vlocity
 * package licence was revoked, making every legacy call fail.
 * @returns {Object} Aura response body
 */
export function buildLicenseExceptionResponse() {
  return wrapAuraError({
    exceptionType: 'System.LicenseException',
    message:
      'The Apex Class BusinessProcessDisplayController is part of the AppExchange Package ' +
      'Vlocity Insurance, and requires a license to use',
    includeCoose: true,
  });
}

/**
 * `IMSCommunityHelperSfiLwc.getSponsorInfo` response.
 * @param {string} adminSystemId - Value for `GRS_ParticId__c`
 * @returns {Object} Aura response body
 */
export function buildSponsorInfoResponse(adminSystemId = ADMIN_SYSTEM_ID) {
  return wrapAuraSuccess(
    {
      getSponsorInfo: {
        Id: 'example-sponsor-record',
        SponsorId__c: 'ENC_EXAMPLE_SPONSOR',
        Order_Id__c: 1,
        User_Sponsor_Name__c: 'EXAMPLE COMPANY',
        isMultiSponsor__c: false,
        isDefault__c: false,
        GRS_ParticId__c: adminSystemId,
        GLH_PartyKey__c: 'ENC_EXAMPLE_PARTY',
        Name: 'USS-000000000',
        GRSPlan__c: '10000',
      },
      pshcpLeftNavInfoHide: false,
      isPSHCP: false,
    },
    '99;a',
  );
}

/**
 * `IMSCommunityHelperSfiLwc.getSponsorInfo` response for a sponsor whose
 * savings section disappeared (e.g., Group Plan closed and moved to NextSteps).
 * Valid logged-in user, `isMultiSponsor__c: true`, no `GRS_ParticId__c`.
 */
export function buildNoSavingsSponsorInfoResponse() {
  return wrapAuraSuccess(
    {
      getSponsorInfo: {
        Id: 'example-sponsor-record',
        SponsorId__c: 'ENC_EXAMPLE_SPONSOR',
        Order_Id__c: 1,
        User_Sponsor_Name__c: 'EXAMPLE COMPANY',
        isMultiSponsor__c: true,
        isDefault__c: false,
        GLH_PartyKey__c: 'ENC_EXAMPLE_PARTY',
        Name: 'USS-000000000',
        User__c: 'example-user',
        User__r: {
          Data_Contact_EID__c: 'example-contact',
          Id: 'example-user',
        },
      },
      pshcpLeftNavInfoHide: false,
      isPSHCP: false,
    },
    '99;a',
  );
}

/**
 * `IMSCommunityHelperSfiLwc.getSponsorInfo` response for a NextSteps sponsor.
 * @param {string} adminSystemId - Value for `GRS_ParticId__c`
 * @returns {Object} Aura response body
 */
export function buildNextStepSponsorInfoResponse(adminSystemId = ADMIN_SYSTEM_ID) {
  return wrapAuraSuccess(
    {
      getSponsorInfo: {
        Id: 'example-sponsor-record',
        SponsorId__c: 'ENC_EXAMPLE_SPONSOR',
        Order_Id__c: 2,
        User_Sponsor_Name__c: 'NEXTSTEP',
        isMultiSponsor__c: true,
        isDefault__c: false,
        GRS_ParticId__c: adminSystemId,
        Name: 'USS-000000000',
        GRSPlan__c: '10000',
        User__c: 'example-user',
      },
      pshcpLeftNavInfoHide: false,
      isPSHCP: false,
    },
    '132;a',
  );
}

/**
 * `getPlanSelectionScreenData` response for a NextSteps sponsor holding
 * only the newly transferred RRSP2 account.
 */
export function buildNextStepPlanSelectionResponse() {
  return wrapAuraSuccess(
    {
      defaultPlanCode: 'RRSP2',
      planOptionsList: [
        {
          agreementId: 'ENC_EXAMPLE_RRSP2',
          label: "REG'D RETIREMENT SAVINGS PLAN 2 (RRSP2)",
          languageAgnosticLabel: 'RRSP2',
          value: 'RRSP2',
          isSelected: true,
        },
      ],
      plansList: [
        {
          PlanCode: '28',
          StatusCode: 'A',
          IsRegistered: true,
          EnglishShortName: 'RRSP2',
          EnrollmentDate: '2026-11-02T00:00:00',
          Model: 'RSP',
          LongNameEnglish: "REG'D RETIREMENT SAVINGS PLAN 2",
          agreementId: 'ENC_EXAMPLE_RRSP2',
        },
      ],
      isSuccess: true,
    },
    '144;a',
  );
}

/**
 * `MclawGrsaActivityPlansController.getPlanSelectionScreenData` response.
 *
 * `plansList[]` replaces the legacy `IPResult.MemberPlans[]`, carrying the same
 * `agreementId` / `EnglishShortName` / `LongNameEnglish` / `EnrollmentDate`
 * fields the consolidated account model stores.
 *
 * @returns {Object} Aura response body
 */
export function buildPlanSelectionResponse() {
  return wrapAuraSuccess({
    defaultPlanCode: 'DPSP',
    planOptionsList: [
      {
        agreementId: DPSP_AGREEMENT_ID,
        label: 'DEFERRED PROFIT SHARING PLAN (DPSP)',
        languageAgnosticLabel: 'DPSP',
        value: 'DPSP',
        isSelected: true,
      },
      {
        agreementId: RRSP_AGREEMENT_ID,
        label: 'REGISTERED RETIREMENT SAVINGS PLAN (RRSP)',
        languageAgnosticLabel: 'RRSP',
        value: 'RRSP',
      },
    ],
    plansList: [
      {
        SpousalPlan: { IsRelatedSpousalPlan: false },
        LegalNameEnglish: 'DEFERRED PROFIT SHARING PLAN FOR THE EMPLOYEES OF EXAMPLE CO',
        ModelCode: 7,
        PlanCode: '7',
        StatusCode: 'A',
        IsRegistered: true,
        EnglishShortName: 'DPSP',
        FrenchShortName: 'RPDB',
        EnrollmentDate: '2020-01-06T00:00:00',
        Model: 'DPSP',
        LongNameEnglish: 'DEFERRED PROFIT SHARING PLAN',
        agreementId: DPSP_AGREEMENT_ID,
        AccountFundBalances: [
          {
            MemberDefinedAccount: true,
            AccountCode: 'EMPR',
            InvestmentVehicleBalances: [
              { InvestmentVehicleShortName: 'LUSET', AssetClassName: 'Foreign Equity Funds', Balance: 6000 },
              { InvestmentVehicleShortName: 'LIEIT', AssetClassName: 'Foreign Equity Funds', Balance: 4000 },
            ],
          },
        ],
      },
      {
        SpousalPlan: { IsRelatedSpousalPlan: false },
        LegalNameEnglish: '',
        ModelCode: 1,
        PlanCode: '1',
        StatusCode: 'A',
        IsRegistered: true,
        EnglishShortName: 'RRSP',
        FrenchShortName: 'REER',
        EnrollmentDate: '2021-03-01T00:00:00',
        Model: 'RSP',
        LongNameEnglish: 'REGISTERED RETIREMENT SAVINGS PLAN',
        agreementId: RRSP_AGREEMENT_ID,
        AccountFundBalances: [
          {
            MemberDefinedAccount: true,
            AccountCode: 'MEM',
            InvestmentVehicleBalances: [
              { InvestmentVehicleShortName: 'S120', AssetClassName: 'Canadian Equity Funds', Balance: 5000 },
            ],
          },
        ],
      },
    ],
    isSuccess: true,
  });
}

/**
 * Two settled activity rows.
 *
 * Field names are identical to the legacy Vlocity `IPResult.Activities[]`,
 * which keeps the transaction IDs stable.
 *
 * @returns {Array<Object>} Activity rows
 */
export function buildActivities() {
  return [
    {
      InvestmentVehicleAndAccountLongName: 'International Equity Index (TDAM)-Employer',
      IsStockFund: false,
      Date: '2026-08-28T00:00:00',
      Activity: 'New contribution',
      Amount: 100,
      InterestRateOrUnitPrice: 200,
      Units: 0.5,
    },
    {
      InvestmentVehicleAndAccountLongName: 'U.S. Equity Index (TDAM)-Employer',
      IsStockFund: false,
      Date: '2026-08-28T00:00:00',
      Activity: 'New contribution',
      Amount: 150.25,
      InterestRateOrUnitPrice: 500,
      Units: 0.3005,
    },
  ];
}

/**
 * `MclawGrsaActivityPlansController.getActivityReportByPlanCode` response.
 *
 * @param {Object} options - Overrides
 * @param {number} options.openingBalance - "Value of this plan on <start>" amount
 * @param {number} options.closingBalance - `Summary.Total.Value`
 * @param {Array<Object>} options.activities - Activity rows (omit the key for a quiet period)
 * @param {string} options.startDate - Range start, used in the opening description
 * @param {string} options.endDate - Range end, used in the total description
 * @returns {Object} Aura response body
 */
export function buildActivityReportResponse({
  openingBalance = 10000,
  closingBalance = 10500,
  activities = buildActivities(),
  startDate = 'August 21, 2026',
  endDate = 'September 8, 2026',
} = {}) {
  const data = {
    PlanShortName: 'DPSP',
    StartDate: '2026-08-21T00:00:00',
    EndDate: '2026-09-08T00:00:00',
    Summary: {
      Heading: 'Summary of activity in your DPSP',
      Details: [
        { Description: `Value of this plan on ${startDate}`, Value: openingBalance },
        { Description: 'Contributions made by the company', Value: 250.25 },
        { Description: 'Change in the market value of your investments', Value: 249.75 },
      ],
      Total: { Description: `Value of this plan on ${endDate}`, Value: closingBalance },
    },
    Breakdown: {
      AssetClasses: [
        {
          Name: 'Foreign Equity Funds',
          InvestmentVehicles: [
            {
              InvestmentVehicleLongName: 'U.S. Equity Index (TDAM)',
              Units: 12,
              CurrentPrice: 500,
              CurrentValue: 6000,
              IsStockFund: false,
            },
          ],
        },
      ],
      Total: closingBalance,
    },
  };

  if (activities !== null) {
    data.Activities = activities;
  }

  return wrapAuraSuccess(
    {
      activityReportMap: { success: true, data },
      isSuccess: true,
    },
    '180;a',
  );
}

/**
 * Build a failed-envelope activity report response.
 *
 * Server-side validation failures (for example the one-year date range limit)
 * arrive as `success: false` with HTTP 200 rather than as an Apex exception.
 *
 * @param {string} message - Failure reason from the server
 * @returns {Object} Aura response body
 */
export function buildActivityReportFailureResponse(message = 'Make sure your date range is not more than a year.') {
  return wrapAuraSuccess(
    {
      activityReportMap: { success: false, message },
      isSuccess: false,
    },
    '180;a',
  );
}

/**
 * Build a mock `fetch` Response for a parsed Aura body.
 * @param {Object} body - Response body to serialise
 * @param {boolean} secureWrapper - Wrap in the `/*-secure-` comment guard
 * @returns {Object} Mock Response object
 */
export function mockFetchResponse(body, secureWrapper = false) {
  const json = JSON.stringify(body);
  const text = secureWrapper ? `/*-secure-\n${json}\n*/` : json;

  return {
    ok: true,
    status: 200,
    statusText: '',
    url: 'https://my.canadalife.com/s/sfsites/aura',
    headers: {
      get: (name) => (name === 'content-type' ? 'application/json' : null),
      entries: () => [['content-type', 'application/json']],
    },
    text: () => Promise.resolve(text),
  };
}
/** A contribution that is not invested yet: no price and no units */
export const PENDING_ACTIVITY = {
  InvestmentVehicleAndAccountLongName: 'U.S. Equity Index (TDAM)-Member',
  IsStockFund: false,
  Date: '2026-09-04T00:00:00',
  Activity: 'New contribution  - awaiting investment',
  Amount: 50,
  InterestRateOrUnitPrice: null,
  Units: null,
};
