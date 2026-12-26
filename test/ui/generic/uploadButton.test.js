/**
 * Tests for Generic Upload Button Component
 */

import { createUploadButton } from '../../../src/ui/generic/components/uploadButton';
import { darkenColor } from '../../../src/ui/generic/components/uploadButton';

describe('Generic Upload Button Component', () => {
  describe('createUploadButton', () => {
    it('creates an upload button when authenticated', () => {
      const onUploadClick = vi.fn();
      const container = createUploadButton({
        isAuthenticated: true,
        institutionName: 'MBNA',
        onUploadClick,
      });

      expect(container).toBeDefined();
      expect(container.id).toBe('generic-upload-button-container');

      const button = container.querySelector('#generic-upload-button');
      expect(button).not.toBeNull();
      expect(button.textContent).toBe('Upload to Monarch');
      expect(button.disabled).toBe(false);
    });

    it('uses the shared green unless a button color is given', () => {
      const green = createUploadButton({ isAuthenticated: true, institutionName: 'MBNA' }).querySelector(
        '#generic-upload-button',
      );
      expect(green.style.backgroundColor).toBe('rgb(40, 167, 69)');

      const blue = createUploadButton({
        isAuthenticated: true,
        institutionName: 'iA',
        buttonColor: '#064DD9',
      }).querySelector('#generic-upload-button');
      expect(blue.style.backgroundColor).toBe('rgb(6, 77, 217)');
    });

    it('keeps a minimum width when given one, so busy labels cannot shrink it', () => {
      const withWidth = createUploadButton({
        isAuthenticated: true,
        institutionName: 'iA',
        minWidthPx: 150,
      }).querySelector('#generic-upload-button');
      expect(withWidth.style.minWidth).toBe('150px');
      expect(withWidth.style.whiteSpace).toBe('nowrap');

      const without = createUploadButton({ isAuthenticated: true, institutionName: 'iA' }).querySelector(
        '#generic-upload-button',
      );
      expect(without.style.minWidth).toBe('');
    });

    it('can be created already busy: disabled, with the given label', () => {
      const button = createUploadButton({
        isAuthenticated: true,
        institutionName: 'iA',
        busyLabel: 'Syncing...',
      }).querySelector('#generic-upload-button');
      expect(button.disabled).toBe(true);
      expect(button.textContent).toBe('Syncing...');
    });

    it('calls onUploadClick when button is clicked', () => {
      const onUploadClick = vi.fn();
      const container = createUploadButton({
        isAuthenticated: true,
        institutionName: 'MBNA',
        onUploadClick,
      });

      const button = container.querySelector('#generic-upload-button');
      button.click();
      expect(onUploadClick).toHaveBeenCalledTimes(1);
      expect(onUploadClick).toHaveBeenCalledWith(button);
    });

    it('shows waiting message when not authenticated', () => {
      const container = createUploadButton({
        isAuthenticated: false,
        institutionName: 'MBNA',
      });

      const button = container.querySelector('#generic-upload-button');
      expect(button).toBeNull();

      const waitingMessage = container.querySelector('#generic-auth-waiting-message');
      expect(waitingMessage).not.toBeNull();
      expect(waitingMessage.textContent).toContain('MBNA');
      expect(waitingMessage.textContent).toContain('session to be detected');

      const helpText = container.querySelector('#generic-auth-help-text');
      expect(helpText).not.toBeNull();
      expect(helpText.textContent).toContain('MBNA');
    });

    it('uses institution name in waiting message', () => {
      const container = createUploadButton({
        isAuthenticated: false,
        institutionName: 'Rogers Bank',
      });

      const waitingMessage = container.querySelector('#generic-auth-waiting-message');
      expect(waitingMessage.textContent).toContain('Rogers Bank');

      const helpText = container.querySelector('#generic-auth-help-text');
      expect(helpText.textContent).toContain('Rogers Bank');
    });
  });

  describe('darkenColor', () => {
    it('darkens a hex color', () => {
      const result = darkenColor('#ffffff', 20);
      // Each channel: 255 - round(2.55 * 20) = 255 - 51 = 204 = 0xCC
      expect(result).toBe('#cccccc');
    });

    it('does not go below 0', () => {
      const result = darkenColor('#000000', 20);
      expect(result).toBe('#000000');
    });

    it('defaults to 20% darkening', () => {
      const result = darkenColor('#ffffff');
      expect(result).toBe('#cccccc');
    });
  });
});
