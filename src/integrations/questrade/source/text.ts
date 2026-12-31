/**
 * Reads Questrade's texts, which can be missing
 *
 * @module integrations/questrade/source/text
 */

/**
 * Clean a string value - trim whitespace and replace null/undefined with empty string
 * @param {*} value - Value to clean
 * @returns {string} Cleaned string
 */
export function cleanString(value) {
  if (value === null || value === undefined) {
    return '';
  }
  return String(value).trim();
}
