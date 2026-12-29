import { clearRegistry, registerIntegration } from '../../src/core/integrationRegistry';
import mbnaManifest from '../../src/integrations/mbna/manifest';
import questradeManifest from '../../src/integrations/questrade/manifest';
import {
  createGenericAccountCards,
  renderHoldingsMappingsSection,
} from '../../src/ui/components/settingsModalAccountCards';

describe('createGenericAccountCards', () => {
  const integrationId = 'mbna';
  const accounts = [
    {
      mbnaAccount: { id: 'acc-1', nickname: 'Example Card' },
      monarchAccount: null,
      syncEnabled: true,
    },
  ];

  const renderCards = () => {
    const container = createGenericAccountCards(integrationId, accounts, () => {});
    document.body.appendChild(container);
    return {
      header: document.getElementById(`${integrationId}-account-header-acc-1`),
      content: document.getElementById(`${integrationId}-expandable-acc-1`),
      toggleContainer: document.getElementById(`${integrationId}-toggle-container-acc-1`),
    };
  };

  beforeAll(() => {
    [mbnaManifest, questradeManifest].forEach((manifest) =>
      registerIntegration({
        manifest,
        api: {},
        auth: {},
        injectionPoint: { selectors: [], containerId: 'x' },
      }),
    );
  });
  afterAll(() => clearRegistry());

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('shows a message instead of cards when there are no accounts', () => {
    const result = createGenericAccountCards(integrationId, [], () => {});

    expect(result.tagName).toBe('P');
    expect(result.textContent).toContain('No accounts found');
  });

  describe('card header click', () => {
    it('expands the card, then collapses it on a second click', () => {
      const { header, content } = renderCards();
      expect(content.style.display).not.toBe('block');

      header.click();
      expect(content.style.display).toBe('block');

      header.click();
      expect(content.style.display).toBe('none');
    });

    it('names the switches of the account for screen readers', () => {
      const { content, toggleContainer } = renderCards();
      expect(toggleContainer.querySelector('input').getAttribute('aria-label')).toBe('Sync Example Card');
      const switches = [...content.querySelectorAll('input[type="checkbox"]')];
      expect(switches.length).toBeGreaterThan(0);
      switches.forEach((input) => expect(input.getAttribute('aria-label')).toBeTruthy());
    });

    it('does not expand the card when the sync toggle is clicked', () => {
      const { content, toggleContainer } = renderCards();
      const displayBefore = content.style.display;

      toggleContainer.dispatchEvent(new MouseEvent('click', { bubbles: true }));

      expect(content.style.display).toBe(displayBefore);
    });
  });

  describe('holdings mappings', () => {
    it('lists each mapping with its own delete button, and one to delete them all', () => {
      const entry = {
        holdingsMappings: {
          'sec-1': { symbol: 'XYZ', securityId: 'm-1', holdingId: 'h-1' },
          'sec-2': { symbol: 'ABC', securityId: 'm-2', holdingId: 'h-2' },
        },
      };

      const section = renderHoldingsMappingsSection('questrade', entry, 'acc-1', () => {});
      document.body.appendChild(section);

      expect(document.getElementById('holding-delete-questrade-acc-1-0')).not.toBeNull();
      expect(document.getElementById('holding-delete-questrade-acc-1-1')).not.toBeNull();
      expect(document.getElementById('holdings-delete-all-questrade-acc-1').textContent).toBe('Delete All Mappings');
    });
  });
});
