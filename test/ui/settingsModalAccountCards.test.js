import { clearRegistry, registerIntegration } from '../../src/core/integrationRegistry';
import mbnaManifest from '../../src/integrations/mbna/manifest';
import { createGenericAccountCards } from '../../src/ui/components/settingsModalAccountCards';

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
    registerIntegration({
      manifest: mbnaManifest,
      api: {},
      auth: {},
      injectionPoint: { selectors: [], containerId: 'x' },
    });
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

    it('does not expand the card when the sync toggle is clicked', () => {
      const { content, toggleContainer } = renderCards();
      const displayBefore = content.style.display;

      toggleContainer.dispatchEvent(new MouseEvent('click', { bubbles: true }));

      expect(content.style.display).toBe(displayBefore);
    });
  });
});
