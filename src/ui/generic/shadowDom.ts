/**
 * Shadow DOM lookup for sites that render inside open shadow roots.
 *
 * @module ui/generic/shadowDom
 */

/**
 * `querySelectorAll` that also searches every open shadow root, at any depth.
 *
 * @param selector - CSS selector, matched within each root on its own
 * @param root - Where to start
 * @returns Matching elements, outer roots first
 */
export function queryAllDeep(selector: string, root: Document | ShadowRoot = document): Element[] {
  const matches = Array.from(root.querySelectorAll(selector));
  root.querySelectorAll('*').forEach((element) => {
    if (element.shadowRoot) matches.push(...queryAllDeep(selector, element.shadowRoot));
  });
  return matches;
}
