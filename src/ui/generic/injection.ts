import type { InjectionInsertMethod, InjectionSelector } from '../../integrations/types';
import { queryAllDeep } from './shadowDom';

export interface InjectionTarget {
  element: HTMLElement;
  insertMethod: InjectionInsertMethod;
}

function isElementVisible(el: HTMLElement): boolean {
  return el.offsetParent !== null || el.offsetWidth > 0 || el.offsetHeight > 0;
}

/** The ancestor some levels up, or null when that is the body or beyond: the page is not laid out as expected */
function climb(element: HTMLElement, levels: number): HTMLElement | null {
  let current: HTMLElement | null = element;
  for (let level = 0; level < levels && current; level += 1) current = current.parentElement;
  return current === document.body ? null : current;
}

/** The target of the first selector that matches; its first visible match is preferred */
export function findTarget(selectors: InjectionSelector[], shadowDom = false): InjectionTarget | null {
  for (const { selector, insertMethod, ancestorLevels = 0, last } of selectors) {
    const elements = [...(shadowDom ? queryAllDeep(selector) : document.querySelectorAll(selector))] as HTMLElement[];
    const match = last ? elements.at(-1) : (elements.find(isElementVisible) ?? elements[0]);
    const element = match && ancestorLevels > 0 ? climb(match, ancestorLevels) : match;
    if (element) return { element, insertMethod };
  }
  return null;
}

export function insertElement(
  container: HTMLElement,
  target: HTMLElement,
  method: InjectionInsertMethod = 'insertAfter',
): void {
  switch (method) {
    case 'prepend':
      target.insertBefore(container, target.firstChild);
      return;
    case 'append':
      target.appendChild(container);
      return;
    case 'insertBefore':
      target.parentNode!.insertBefore(container, target);
      return;
    case 'insertAfter':
      target.parentNode!.insertBefore(container, target.nextSibling);
      return;
    case 'prependToSecondChild':
      target.children[1].insertBefore(container, target.children[1].firstChild);
      return;
    default: {
      const exhaustiveMethod: never = method;
      throw new Error(`Unsupported injection method: ${exhaustiveMethod}`);
    }
  }
}
