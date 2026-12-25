/**
 * Tests for Monarch API - Core Functions
 *
 * Covers: callGraphQL, callMonarchGraphQL, setupMonarchTokenCapture, listMonarchAccounts,
 * uploadBalanceToMonarch, uploadTransactionsToMonarch, getMonarchCategoriesAndGroups,
 * checkTokenStatus, getToken, Error Handling, searchSecurities, createManualHolding, updateHolding
 */

import { withReadCache } from '../../src/core/readCache';
import '../setup';
import {
  callGraphQL,
  callMonarchGraphQL,
  setupMonarchTokenCapture,
  listMonarchAccounts,
  uploadBalanceToMonarch,
  uploadTransactionsToMonarch,
  getMonarchCategoriesAndGroups,
  searchSecurities,
  createManualHolding,
  updateHolding,
  setAccountLogo,
  checkTokenStatus,
  getToken,
} from '../../src/api/monarch';
import authService from '../../src/services/auth';
import stateManager from '../../src/core/state';
import { debugLog } from '../../src/core/utils';

// Mock all external dependencies
vi.mock('../../src/services/auth', () => {
  const mock = {
    checkMonarchAuth: vi.fn(),
    getMonarchCredentials: vi.fn(),
    setupMonarchTokenCapture: vi.fn(),
    clearMonarchCredentials: vi.fn(),
  };
  return { ...mock, default: mock };
});

vi.mock('../../src/core/state', () => {
  const mock = {
    setMonarchAuth: vi.fn(),
    getState: vi.fn(),
  };
  return { ...mock, default: mock };
});

vi.mock('../../src/core/utils', () => ({
  debugLog: vi.fn(),
}));

vi.mock('../../src/ui/components/accountSelectorWithCreate', () => ({
  showMonarchAccountSelectorWithCreate: vi.fn(),
}));

describe('Monarch API - Core', () => {
  let mockGMXmlHttpRequest;
  let mockGMSetValue;
  let mockGMGetValue;

  beforeEach(() => {
    vi.clearAllMocks();
    mockGMXmlHttpRequest = vi.fn();
    mockGMSetValue = vi.fn();
    mockGMGetValue = vi.fn();
    globalThis.GM_xmlhttpRequest = mockGMXmlHttpRequest;
    globalThis.GM_setValue = mockGMSetValue;
    globalThis.GM_getValue = mockGMGetValue;
    authService.checkMonarchAuth.mockReturnValue({
      authenticated: true,
      credentials: { csrfToken: 'test-csrf-token-123', sessionExpiresAt: '2099-12-31T23:59:59Z' },
    });
    authService.getMonarchCredentials.mockReturnValue({ csrfToken: 'test-csrf-token-123', sessionExpiresAt: '2099-12-31T23:59:59Z' });
    stateManager.getState.mockReturnValue({
      currentAccount: { nickname: 'Test Account', name: 'Test Name' },
    });
    vi.spyOn(global, 'setTimeout').mockImplementation((callback) => {
      callback();
      return 1;
    });
  });

  afterEach(() => {
    global.setTimeout.mockRestore?.();
  });

  describe('callGraphQL', () => {
    test('constructs GraphQL request options with authentication', () => {
      const data = { query: 'test query', variables: {} };

      const result = callGraphQL(data);

      expect(authService.checkMonarchAuth).toHaveBeenCalled();
      expect(result).toEqual({
        mode: 'cors',
        method: 'POST',
        headers: {
          accept: '*/*',
          'content-type': 'application/json',
          'x-csrftoken': 'test-csrf-token-123',
          origin: 'https://app.monarch.com',
        },
        body: JSON.stringify(data),
      });
    });

    test('throws error when not authenticated', () => {
      authService.checkMonarchAuth.mockReturnValue({
        authenticated: false,
      });

      expect(() => callGraphQL({})).toThrow('Monarch session not found. Please open Monarch Money in another tab.');
    });
  });

  describe('callMonarchGraphQL', () => {
    test('makes successful GraphQL request', async () => {
      const mockResponse = {
        status: 200,
        responseText: JSON.stringify({ data: { test: 'success' } }),
      };

      mockGMXmlHttpRequest.mockImplementation((options) => {
        setTimeout(() => options.onload(mockResponse), 0);
      });

      const result = await callMonarchGraphQL('TestOperation', 'query test', {});

      expect(result).toEqual({ test: 'success' });
      expect(debugLog).toHaveBeenCalledWith('Calling Monarch GraphQL:', {
        operationName: 'TestOperation',
        query: 'query test',
        variables: {},
      });
    });

    test('handles 401 authentication error', async () => {
      const mockResponse = { status: 401 };

      mockGMXmlHttpRequest.mockImplementation((options) => {
        setTimeout(() => options.onload(mockResponse), 0);
      });

      await expect(callMonarchGraphQL('TestOperation', 'query test', {}))
        .rejects
        .toThrow('Monarch Auth Error: Session was invalid or expired. Please open Monarch Money to refresh.');

      expect(authService.clearMonarchCredentials).toHaveBeenCalled();
    });

    test('handles non-200 status codes', async () => {
      const mockResponse = { status: 500, statusText: 'Internal Server Error' };

      mockGMXmlHttpRequest.mockImplementation((options) => {
        setTimeout(() => options.onload(mockResponse), 0);
      });

      await expect(callMonarchGraphQL('TestOperation', 'query test', {}))
        .rejects
        .toThrow('Monarch API Error: 500');
    });

    describe('error response bodies', () => {
      /** Reject with the given status and raw body */
      function respondWith(status, responseText) {
        mockGMXmlHttpRequest.mockImplementation((options) => {
          setTimeout(() => options.onload({ status, statusText: '', responseText }), 0);
        });
      }

      test('preserves the GraphQL errors array from a 4xx body', async () => {
        // Monarch explains a refused request in the response body, and the status
        // alone cannot distinguish "this field is not accepted" from "the server
        // is having a bad day". Discarding the body made every non-200
        // undiagnosable.
        respondWith(400, JSON.stringify({
          errors: [{
            message: 'Something went wrong while processing: None on request_id: None.',
            locations: [{ line: 1, column: 49 }],
          }],
        }));

        await expect(callMonarchGraphQL('TestOperation', 'query test', {}))
          .rejects
          .toThrow(/Monarch API Error: 400 — .*Something went wrong while processing/);
      });

      test('keeps `locations`, which is often the only clue to the cause', async () => {
        // The message itself can be entirely generic; `locations` is what points
        // at the offending part of the query.
        respondWith(400, JSON.stringify({
          errors: [{ message: 'generic', locations: [{ line: 1, column: 49 }] }],
        }));

        await expect(callMonarchGraphQL('TestOperation', 'query test', {}))
          .rejects
          .toThrow(/"locations":\[\{"line":1,"column":49\}\]/);
      });

      test('falls back to the raw body when it is not JSON', async () => {
        respondWith(502, '<html><body>Bad Gateway</body></html>');

        await expect(callMonarchGraphQL('TestOperation', 'query test', {}))
          .rejects
          .toThrow(/Monarch API Error: 502 — <html>/);
      });

      test('truncates a long body so an error page cannot flood the log', async () => {
        respondWith(500, 'x'.repeat(5000));

        const error = await callMonarchGraphQL('TestOperation', 'query test', {})
          .then(() => null, (e) => e);

        // 500-char body cap, plus the short "Monarch API Error: 500 — " prefix
        expect(error).toBeInstanceOf(Error);
        expect(error.message.length).toBeLessThan(600);
        expect(error.message).toContain('Monarch API Error: 500');
      });

      test('omits the separator entirely when there is no body', async () => {
        respondWith(503, undefined);

        await expect(callMonarchGraphQL('TestOperation', 'query test', {}))
          .rejects
          .toThrow('Monarch API Error: 503');
      });

      test('still short-circuits 401 before reading the body', async () => {
        // Auth handling must keep precedence: credentials are cleared and a
        // dedicated message is thrown, regardless of what the body says.
        respondWith(401, JSON.stringify({ errors: [{ message: 'nope' }] }));

        await expect(callMonarchGraphQL('TestOperation', 'query test', {}))
          .rejects
          .toThrow('Monarch Auth Error: Session was invalid or expired. Please open Monarch Money to refresh.');

        expect(authService.clearMonarchCredentials).toHaveBeenCalled();
      });
    });

    test('handles GraphQL errors in response', async () => {
      const mockResponse = {
        status: 200,
        responseText: JSON.stringify({ errors: [{ message: 'GraphQL error' }] }),
      };

      mockGMXmlHttpRequest.mockImplementation((options) => {
        setTimeout(() => options.onload(mockResponse), 0);
      });

      await expect(callMonarchGraphQL('TestOperation', 'query test', {}))
        .rejects
        .toThrow('[{"message":"GraphQL error"}]');
    });

    test('handles network errors', async () => {
      const mockError = new Error('Network error');

      mockGMXmlHttpRequest.mockImplementation((options) => {
        setTimeout(() => options.onerror(mockError), 0);
      });

      await expect(callMonarchGraphQL('TestOperation', 'query test', {}))
        .rejects
        .toThrow('Network error');
    });

    test('rejects when not authenticated', async () => {
      authService.checkMonarchAuth.mockReturnValue({
        authenticated: false,
      });

      await expect(callMonarchGraphQL('TestOperation', 'query test', {}))
        .rejects
        .toThrow('Monarch session not found.');

      expect(stateManager.setMonarchAuth).toHaveBeenCalledWith(null);
    });
  });

  describe('setupMonarchTokenCapture', () => {
    test('delegates to auth service', () => {
      authService.setupMonarchTokenCapture.mockReturnValue(undefined);

      const result = setupMonarchTokenCapture();

      expect(authService.setupMonarchTokenCapture).toHaveBeenCalled();
      expect(result).toBeUndefined();
    });
  });

  describe('listMonarchAccounts', () => {
    const mockAccountsResponse = {
      accounts: [
        {
          id: 'account1',
          displayName: 'Brokerage Account',
          type: { name: 'brokerage' },
          isHidden: false,
          hideFromList: false,
        },
        {
          id: 'account2',
          displayName: 'Credit Card',
          type: { name: 'credit' },
          isHidden: false,
          hideFromList: false,
        },
        {
          id: 'account3',
          displayName: 'Hidden Account',
          type: { name: 'brokerage' },
          isHidden: true,
          hideFromList: false,
        },
      ],
    };

    test('lists brokerage accounts by default', async () => {
      mockGMXmlHttpRequest.mockImplementation((options) => {
        setTimeout(() => options.onload({
          status: 200,
          responseText: JSON.stringify({ data: mockAccountsResponse }),
        }), 0);
      });

      const result = await listMonarchAccounts();

      expect(result).toHaveLength(1);
      expect(result[0].displayName).toBe('Brokerage Account');
      expect(result[0].type.name).toBe('brokerage');
    });

    test('filters accounts by specified type', async () => {
      mockGMXmlHttpRequest.mockImplementation((options) => {
        setTimeout(() => options.onload({
          status: 200,
          responseText: JSON.stringify({ data: mockAccountsResponse }),
        }), 0);
      });

      const result = await listMonarchAccounts('credit');

      expect(result).toHaveLength(1);
      expect(result[0].displayName).toBe('Credit Card');
      expect(result[0].type.name).toBe('credit');
    });

    test('excludes hidden accounts', async () => {
      mockGMXmlHttpRequest.mockImplementation((options) => {
        setTimeout(() => options.onload({
          status: 200,
          responseText: JSON.stringify({ data: mockAccountsResponse }),
        }), 0);
      });

      const result = await listMonarchAccounts('brokerage');

      // Should only return the non-hidden brokerage account
      expect(result).toHaveLength(1);
      expect(result[0].displayName).toBe('Brokerage Account');
    });
  });


  describe('uploadBalanceToMonarch', () => {
    const mockUploadResponse = {
      session_key: 'test-session-key',
      previews: [{ count: 30 }],
    };

    beforeEach(() => {
      // Mock FormData globally
      globalThis.FormData = vi.fn().mockImplementation(function () {
        return {
          append: vi.fn(),
        };
      });
      globalThis.Blob = vi.fn();
    });

    test('uploads balance successfully', async () => {
      // Mock upload response
      mockGMXmlHttpRequest
        .mockImplementationOnce((options) => {
          setTimeout(() => options.onload({
            status: 200,
            responseText: JSON.stringify(mockUploadResponse),
          }), 0);
        })
        // Mock GraphQL calls for parsing and status checks
        .mockImplementation((options) => {
          const data = JSON.parse(options.data);
          if (data.operationName === 'Web_ParseUploadBalanceHistorySession') {
            setTimeout(() => options.onload({
              status: 200,
              responseText: JSON.stringify({ data: {} }),
            }), 0);
          } else if (data.operationName === 'Web_GetUploadBalanceHistorySession') {
            setTimeout(() => options.onload({
              status: 200,
              responseText: JSON.stringify({
                data: {
                  uploadBalanceHistorySession: { status: 'completed' },
                },
              }),
            }), 0);
          }
        });

      const result = await uploadBalanceToMonarch(
        'monarch123',
        'date,balance\n2024-01-01,1000',
        '2024-01-01',
        '2024-01-31',
      );

      expect(result).toBe(true);
      expect(debugLog).toHaveBeenCalledWith('Starting Monarch balance upload process');
    });

    test('handles upload failure', async () => {
      mockGMXmlHttpRequest.mockImplementation((options) => {
        setTimeout(() => options.onload({
          status: 500,
          statusText: 'Server Error',
        }), 0);
      });

      await expect(uploadBalanceToMonarch(
        'monarch123',
        'date,balance\n2024-01-01,1000',
        '2024-01-01',
        '2024-01-31',
      )).rejects.toThrow('Monarch upload failed: 500 Server Error');
    });

    test('throws error when not authenticated', async () => {
      authService.checkMonarchAuth.mockReturnValue({
        authenticated: false,
      });

      await expect(uploadBalanceToMonarch(
        'monarch123',
        'csv-data',
        '2024-01-01',
        '2024-01-31',
      )).rejects.toThrow('Monarch authentication required for uploading balance history');
    });

    test('throws error when no account ID provided', async () => {
      await expect(uploadBalanceToMonarch(
        null,
        'csv-data',
        '2024-01-01',
        '2024-01-31',
      )).rejects.toThrow('Monarch account ID is required for balance upload');
    });

    test('handles processing timeout', async () => {
      // Mock upload response
      mockGMXmlHttpRequest
        .mockImplementationOnce((options) => {
          options.onload({
            status: 200,
            responseText: JSON.stringify(mockUploadResponse),
          });
        })
        // Mock parse call
        .mockImplementationOnce((options) => {
          options.onload({
            status: 200,
            responseText: JSON.stringify({ data: {} }),
          });
        })
        // Mock status checks that always return 'started' (simulating timeout)
        .mockImplementation((options) => {
          options.onload({
            status: 200,
            responseText: JSON.stringify({
              data: {
                uploadBalanceHistorySession: { status: 'started' },
              },
            }),
          });
        });

      await expect(uploadBalanceToMonarch(
        'monarch123',
        'csv-data',
        '2024-01-01',
        '2024-01-31',
      )).rejects.toThrow('Upload processing timeout');
    }, 70000); // Increase timeout to allow for actual retry logic
  });

  describe('uploadTransactionsToMonarch', () => {
    const mockUploadResponse = {
      session_key: 'test-session-key',
    };

    beforeEach(() => {
      // Mock FormData and Blob globally
      globalThis.FormData = vi.fn().mockImplementation(function () {
        return {
          append: vi.fn(),
        };
      });
      globalThis.Blob = vi.fn();
    });

    test('uploads transactions successfully', async () => {
      // Mock upload response
      mockGMXmlHttpRequest
        .mockImplementationOnce((options) => {
          setTimeout(() => options.onload({
            status: 200,
            responseText: JSON.stringify(mockUploadResponse),
          }), 0);
        })
        // Mock GraphQL calls
        .mockImplementation((options) => {
          const data = JSON.parse(options.data);
          if (data.operationName === 'Web_ParseUploadStatementSession') {
            setTimeout(() => options.onload({
              status: 200,
              responseText: JSON.stringify({ data: {} }),
            }), 0);
          } else if (data.operationName === 'Web_GetUploadStatementSession') {
            setTimeout(() => options.onload({
              status: 200,
              responseText: JSON.stringify({
                data: {
                  uploadStatementSession: {
                    status: 'completed',
                    uploadedStatement: { transactionCount: 5 },
                  },
                },
              }),
            }), 0);
          }
        });

      const result = await uploadTransactionsToMonarch(
        'monarch123',
        'date,description,amount\n2024-01-01,Test,100',
      );

      expect(result).toBe(true);
      expect(debugLog).toHaveBeenCalledWith('Starting Monarch transactions upload process');
    });

    test('includes importPriority all_transactions in parse request', async () => {
      mockGMXmlHttpRequest
        .mockImplementationOnce((options) => {
          setTimeout(() => options.onload({
            status: 200,
            responseText: JSON.stringify(mockUploadResponse),
          }), 0);
        })
        .mockImplementation((options) => {
          const data = JSON.parse(options.data);
          if (data.operationName === 'Web_ParseUploadStatementSession') {
            expect(data.variables.input.importPriority).toBe('all_transactions');
            setTimeout(() => options.onload({
              status: 200,
              responseText: JSON.stringify({ data: {} }),
            }), 0);
          } else if (data.operationName === 'Web_GetUploadStatementSession') {
            setTimeout(() => options.onload({
              status: 200,
              responseText: JSON.stringify({
                data: {
                  uploadStatementSession: {
                    status: 'completed',
                    uploadedStatement: { transactionCount: 2 },
                  },
                },
              }),
            }), 0);
          }
        });

      const result = await uploadTransactionsToMonarch(
        'monarch123',
        'date,description,amount\n2024-01-01,Test,100',
      );

      expect(result).toBe(true);
    });

    test('handles transaction upload with custom options', async () => {
      // Mock successful responses
      mockGMXmlHttpRequest
        .mockImplementationOnce((options) => {
          setTimeout(() => options.onload({
            status: 200,
            responseText: JSON.stringify(mockUploadResponse),
          }), 0);
        })
        .mockImplementation((options) => {
          const data = JSON.parse(options.data);
          if (data.operationName === 'Web_ParseUploadStatementSession') {
            // Verify the options were passed correctly
            expect(data.variables.input.skipCheckForDuplicates).toBe(true);
            expect(data.variables.input.shouldUpdateBalance).toBe(true);
            expect(data.variables.input.importPriority).toBe('all_transactions');
            setTimeout(() => options.onload({
              status: 200,
              responseText: JSON.stringify({ data: {} }),
            }), 0);
          } else if (data.operationName === 'Web_GetUploadStatementSession') {
            setTimeout(() => options.onload({
              status: 200,
              responseText: JSON.stringify({
                data: {
                  uploadStatementSession: {
                    status: 'completed',
                    uploadedStatement: { transactionCount: 3 },
                  },
                },
              }),
            }), 0);
          }
        });

      const result = await uploadTransactionsToMonarch('monarch123', 'csv-data', {
        filename: 'custom-filename.csv',
        shouldUpdateBalance: true,
        skipCheckForDuplicates: true,
      });

      expect(result).toBe(true);
    });

    test('handles upload processing failure', async () => {
      // Mock upload response
      mockGMXmlHttpRequest
        .mockImplementationOnce((options) => {
          options.onload({
            status: 200,
            responseText: JSON.stringify(mockUploadResponse),
          });
        })
        // Mock parse call
        .mockImplementationOnce((options) => {
          options.onload({
            status: 200,
            responseText: JSON.stringify({ data: {} }),
          });
        })
        // Mock failed status check
        .mockImplementation((options) => {
          options.onload({
            status: 200,
            responseText: JSON.stringify({
              data: {
                uploadStatementSession: {
                  status: 'failed',
                  errorMessage: 'Processing failed',
                },
              },
            }),
          });
        });

      await expect(uploadTransactionsToMonarch(
        'monarch123',
        'csv-data',
      )).rejects.toThrow('Monarch transaction upload processing failed: Processing failed');
    });
  });


  describe('getMonarchCategoriesAndGroups', () => {
    test('reuses the list of the same sync only when asked to', async () => {
      let name = 'Old';
      mockGMXmlHttpRequest.mockImplementation((options) => {
        options.onload({ status: 200, responseText: JSON.stringify({ data: { categories: [{ name }] } }) });
      });
      const load = async (options) => (await getMonarchCategoriesAndGroups(options)).categories[0].name;

      await withReadCache(async () => {
        await load({ reuse: true });
        name = 'New';
        expect(await load({ reuse: true })).toBe('Old');
        expect(await load()).toBe('New'); // a category picker
        expect(await load({ reuse: true })).toBe('New');
      });
      expect(mockGMXmlHttpRequest).toHaveBeenCalledTimes(2);
    });

    test('retrieves categories and groups successfully', async () => {
      const mockData = {
        categoryGroups: [{ id: 'group1', name: 'Group 1' }],
        categories: [{ id: 'cat1', name: 'Category 1' }],
      };

      mockGMXmlHttpRequest.mockImplementation((options) => {
        setTimeout(() => options.onload({
          status: 200,
          responseText: JSON.stringify({ data: mockData }),
        }), 0);
      });

      const result = await getMonarchCategoriesAndGroups();

      expect(result).toEqual(mockData);
      expect(mockGMXmlHttpRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            'x-csrftoken': 'test-csrf-token-123',
          }),
        }),
      );
    });
  });

  describe('checkTokenStatus', () => {
    test('delegates to auth service', () => {
      const mockStatus = { authenticated: true, credentials: { csrfToken: 'test-csrf', sessionExpiresAt: null } };
      authService.checkMonarchAuth.mockReturnValue(mockStatus);

      const result = checkTokenStatus();

      expect(authService.checkMonarchAuth).toHaveBeenCalled();
      expect(result).toEqual(mockStatus);
    });
  });

  describe('getToken', () => {
    test('returns csrf token from credentials', () => {
      authService.getMonarchCredentials.mockReturnValue({ csrfToken: 'test-csrf-token', sessionExpiresAt: null });

      const result = getToken();

      expect(authService.getMonarchCredentials).toHaveBeenCalled();
      expect(result).toBe('test-csrf-token');
    });
  });

  describe('Error Handling', () => {
    test('handles missing session key in upload response', async () => {
      mockGMXmlHttpRequest.mockImplementation((options) => {
        setTimeout(() => options.onload({
          status: 200,
          responseText: JSON.stringify({}), // No session_key
        }), 0);
      });

      await expect(uploadBalanceToMonarch(
        'monarch123',
        'csv-data',
        '2024-01-01',
        '2024-01-31',
      )).rejects.toThrow('Upload failed: Monarch did not return a session key.');
    });

    test('handles unknown upload status', async () => {
      const mockUploadResponse = { session_key: 'test-key', previews: [{ count: 1 }] };

      mockGMXmlHttpRequest
        .mockImplementationOnce((options) => {
          options.onload({
            status: 200,
            responseText: JSON.stringify(mockUploadResponse),
          });
        })
        .mockImplementationOnce((options) => {
          options.onload({
            status: 200,
            responseText: JSON.stringify({ data: {} }),
          });
        })
        .mockImplementation((options) => {
          options.onload({
            status: 200,
            responseText: JSON.stringify({
              data: {
                uploadBalanceHistorySession: { status: 'unknown_status' },
              },
            }),
          });
        });

      await expect(uploadBalanceToMonarch(
        'monarch123',
        'csv-data',
        '2024-01-01',
        '2024-01-31',
      )).rejects.toThrow('Unknown upload status: unknown_status');
    });
  });

  describe('searchSecurities', () => {
    test('searches for securities with default options', async () => {
      const mockSecurities = [
        {
          id: 'sec123',
          name: 'Test Company',
          type: 'equity',
          ticker: 'TEST',
          currentPrice: 100.50,
        },
      ];

      mockGMXmlHttpRequest.mockImplementation((options) => {
        setTimeout(() => options.onload({
          status: 200,
          responseText: JSON.stringify({
            data: { securities: mockSecurities },
          }),
        }), 0);
      });

      const result = await searchSecurities('TEST');

      expect(result).toEqual(mockSecurities);
      expect(mockGMXmlHttpRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'POST',
          data: expect.stringContaining('SecuritySearch'),
        }),
      );
    });

    test('searches for securities with custom options', async () => {
      const mockSecurities = [
        { id: 'sec1', ticker: 'AMZN', name: 'Amazon.com Inc.' },
        { id: 'sec2', ticker: 'AMZY', name: 'YieldMax AMZN ETF' },
      ];

      mockGMXmlHttpRequest.mockImplementation((options) => {
        const data = JSON.parse(options.data);
        expect(data.variables.limit).toBe(10);
        expect(data.variables.orderByPopularity).toBe(false);
        setTimeout(() => options.onload({
          status: 200,
          responseText: JSON.stringify({
            data: { securities: mockSecurities },
          }),
        }), 0);
      });

      const result = await searchSecurities('AMZN', {
        limit: 10,
        orderByPopularity: false,
      });

      expect(result).toEqual(mockSecurities);
    });

    test('returns empty array when no securities found', async () => {
      mockGMXmlHttpRequest.mockImplementation((options) => {
        setTimeout(() => options.onload({
          status: 200,
          responseText: JSON.stringify({
            data: { securities: [] },
          }),
        }), 0);
      });

      const result = await searchSecurities('NONEXISTENT');

      expect(result).toEqual([]);
    });

    test('handles authentication errors', async () => {
      authService.checkMonarchAuth.mockReturnValue({
        authenticated: false,
      });

      await expect(searchSecurities('TEST'))
        .rejects
        .toThrow('Monarch session not found.');
    });
  });

  describe('createManualHolding', () => {
    test('creates manual holding successfully', async () => {
      const mockHolding = {
        id: 'holding123',
        ticker: 'AMZN',
      };

      mockGMXmlHttpRequest.mockImplementation((options) => {
        setTimeout(() => options.onload({
          status: 200,
          responseText: JSON.stringify({
            data: {
              createManualHolding: {
                holding: mockHolding,
                errors: null,
              },
            },
          }),
        }), 0);
      });

      const result = await createManualHolding('account123', 'security456', 100);

      expect(result).toEqual(mockHolding);
      expect(mockGMXmlHttpRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'POST',
          data: expect.stringContaining('Common_CreateManualHolding'),
        }),
      );
    });

    test('throws error when creation fails with errors', async () => {
      mockGMXmlHttpRequest.mockImplementation((options) => {
        setTimeout(() => options.onload({
          status: 200,
          responseText: JSON.stringify({
            data: {
              createManualHolding: {
                holding: null,
                errors: {
                  message: 'Invalid security ID',
                  code: 'INVALID_SECURITY',
                },
              },
            },
          }),
        }), 0);
      });

      await expect(createManualHolding('account123', 'invalid', 100))
        .rejects
        .toThrow('Invalid security ID');
    });

    test('handles network errors', async () => {
      const mockError = new Error('Network error');

      mockGMXmlHttpRequest.mockImplementation((options) => {
        setTimeout(() => options.onerror(mockError), 0);
      });

      await expect(createManualHolding('account123', 'security456', 100))
        .rejects
        .toThrow('Network error');
    });

    test('handles authentication errors', async () => {
      authService.checkMonarchAuth.mockReturnValue({
        authenticated: false,
      });

      await expect(createManualHolding('account123', 'security456', 100))
        .rejects
        .toThrow('Monarch session not found.');
    });
  });

  describe('updateHolding', () => {
    test('updates holding successfully with all fields', async () => {
      mockGMXmlHttpRequest.mockImplementation((options) => {
        const data = JSON.parse(options.data);
        expect(data.variables.input).toEqual({
          id: 'holding123',
          quantity: 150,
          costBasis: 200.50,
          securityType: 'equity',
        });

        setTimeout(() => options.onload({
          status: 200,
          responseText: JSON.stringify({
            data: {
              updateHolding: {
                holding: { id: 'holding123' },
                errors: null,
              },
            },
          }),
        }), 0);
      });

      const result = await updateHolding('holding123', {
        quantity: 150,
        costBasis: 200.50,
        securityType: 'equity',
      });

      expect(result).toBe('holding123');
    });

    test('updates holding with partial fields', async () => {
      mockGMXmlHttpRequest.mockImplementation((options) => {
        const data = JSON.parse(options.data);
        expect(data.variables.input).toEqual({
          id: 'holding123',
          quantity: 150,
        });

        setTimeout(() => options.onload({
          status: 200,
          responseText: JSON.stringify({
            data: {
              updateHolding: {
                holding: { id: 'holding123' },
                errors: null,
              },
            },
          }),
        }), 0);
      });

      const result = await updateHolding('holding123', { quantity: 150 });

      expect(result).toBe('holding123');
    });

    test('throws error when update fails with errors', async () => {
      mockGMXmlHttpRequest.mockImplementation((options) => {
        setTimeout(() => options.onload({
          status: 200,
          responseText: JSON.stringify({
            data: {
              updateHolding: {
                holding: null,
                errors: {
                  message: 'Invalid quantity',
                  code: 'INVALID_QUANTITY',
                },
              },
            },
          }),
        }), 0);
      });

      await expect(updateHolding('holding123', { quantity: -10 }))
        .rejects
        .toThrow('Invalid quantity');
    });

    test('handles authentication errors', async () => {
      authService.checkMonarchAuth.mockReturnValue({
        authenticated: false,
      });

      await expect(updateHolding('holding123', { quantity: 150 }))
        .rejects
        .toThrow('Monarch session not found.');
    });
  });

  describe('setAccountLogo', () => {
    test('sets account logo successfully', async () => {
      const mockResponse = {
        id: 'account123',
        name: 'Test Account',
        logoUrl: 'https://res.cloudinary.com/monarch-money/image/authenticated/test-logo',
        hasCustomizedLogo: true,
      };

      mockGMXmlHttpRequest.mockImplementation((options) => {
        const data = JSON.parse(options.data);
        expect(data.operationName).toBe('Common_SetAccountLogo');
        expect(data.variables.input.accountId).toBe('account123');
        expect(data.variables.input.cloudinaryPublicId).toBe('production/account_logos/test-logo');

        setTimeout(() => options.onload({
          status: 200,
          responseText: JSON.stringify({
            data: {
              setAccountLogo: {
                account: mockResponse,
                errors: null,
              },
            },
          }),
        }), 0);
      });

      const result = await setAccountLogo('account123', 'production/account_logos/test-logo');

      expect(result).toEqual(mockResponse);
      expect(debugLog).toHaveBeenCalledWith('Setting account logo:', {
        accountId: 'account123',
        cloudinaryPublicId: 'production/account_logos/test-logo',
      });
      expect(debugLog).toHaveBeenCalledWith(
        'Successfully set logo for account Test Account (ID: account123)',
      );
    });

    test('throws error when accountId is missing', async () => {
      await expect(setAccountLogo(null, 'production/account_logos/test-logo'))
        .rejects
        .toThrow('Account ID is required');
    });

    test('throws error when cloudinaryPublicId is missing', async () => {
      await expect(setAccountLogo('account123', null))
        .rejects
        .toThrow('Cloudinary public ID is required');
    });

    test('throws error when cloudinaryPublicId is empty string', async () => {
      await expect(setAccountLogo('account123', ''))
        .rejects
        .toThrow('Cloudinary public ID is required');
    });

    test('throws error when API returns errors', async () => {
      mockGMXmlHttpRequest.mockImplementation((options) => {
        setTimeout(() => options.onload({
          status: 200,
          responseText: JSON.stringify({
            data: {
              setAccountLogo: {
                account: null,
                errors: {
                  message: 'Invalid cloudinary public ID',
                  code: 'INVALID_CLOUDINARY_ID',
                },
              },
            },
          }),
        }), 0);
      });

      await expect(setAccountLogo('account123', 'invalid-logo-id'))
        .rejects
        .toThrow('Invalid cloudinary public ID');
    });

    test('throws default error message when API errors have no message', async () => {
      mockGMXmlHttpRequest.mockImplementation((options) => {
        setTimeout(() => options.onload({
          status: 200,
          responseText: JSON.stringify({
            data: {
              setAccountLogo: {
                account: null,
                errors: {
                  code: 'UNKNOWN_ERROR',
                },
              },
            },
          }),
        }), 0);
      });

      await expect(setAccountLogo('account123', 'some-logo-id'))
        .rejects
        .toThrow('Failed to set account logo');
    });

    test('handles network errors', async () => {
      const mockError = new Error('Network error');

      mockGMXmlHttpRequest.mockImplementation((options) => {
        setTimeout(() => options.onerror(mockError), 0);
      });

      await expect(setAccountLogo('account123', 'production/account_logos/test-logo'))
        .rejects
        .toThrow('Network error');
    });

    test('handles authentication errors', async () => {
      authService.checkMonarchAuth.mockReturnValue({
        authenticated: false,
      });

      await expect(setAccountLogo('account123', 'production/account_logos/test-logo'))
        .rejects
        .toThrow('Monarch session not found.');
    });

    test('handles 401 authentication error', async () => {
      mockGMXmlHttpRequest.mockImplementation((options) => {
        setTimeout(() => options.onload({
          status: 401,
        }), 0);
      });

      await expect(setAccountLogo('account123', 'production/account_logos/test-logo'))
        .rejects
        .toThrow('Monarch Auth Error: Session was invalid or expired.');

      expect(authService.clearMonarchCredentials).toHaveBeenCalled();
    });
  });

});
