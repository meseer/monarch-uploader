/** Stylesheets of the injected card: its layouts, and what an integration adds. */

/**
 * Add a stylesheet once, where it reaches `target`: in <head>, or in the shadow
 * root that holds it (page styles do not reach into shadow roots).
 */
export function addStylesheet(styleId: string, css: string, target: HTMLElement): void {
  const targetRoot = target.getRootNode();
  const parent = targetRoot instanceof ShadowRoot ? targetRoot : document.head;
  if (parent.querySelector(`#${styleId}`)) return;
  const style = document.createElement('style');
  style.id = styleId;
  style.textContent = css;
  parent.appendChild(style);
}

/**
 * Add the stylesheet for the `bar`, `compact` and `inline` layouts. It is a
 * stylesheet, not inline styles, because the container's children are rebuilt
 * on every initialization. All layouts hide the "X → Monarch Money" subtitle
 * (the status line already names the institution) to keep the element short.
 */
export function ensureLayoutStyles(
  containerId: string,
  integrationId: string,
  layout: 'bar' | 'compact' | 'inline',
  target: HTMLElement,
): void {
  const root = `#${containerId}`;
  const status = `${root} > #generic-connection-status`;
  const shared = `
    ${root}[data-layout] { display: grid; align-items: center; }
    ${root}[data-layout] > * { margin: 0 !important; }
    ${root}[data-layout] > #${integrationId}-ui-header { grid-area: head; }
    ${root}[data-layout] #${integrationId}-uploader-subtitle { display: none; }
    ${root}[data-layout] > #generic-upload-button-container { grid-area: btn; }
    ${root}[data-layout] #generic-upload-button { margin: 0 !important; }
    ${status} {
      grid-area: stat; border: none !important; padding: 0 !important;
      background: none !important; font-size: 12px !important; min-width: 0;
    }
    ${status} > * { margin: 0 !important; padding: 0 !important; font-size: 12px !important; }
  `;

  const barCss = `
    ${root}[data-layout="bar"] {
      grid-template-columns: minmax(0, 1fr) auto;
      grid-template-areas: "head btn" "stat btn";
      gap: 4px 20px;
    }
    ${root}[data-layout="bar"] > #generic-connection-status {
      flex-direction: column !important; flex-wrap: nowrap; gap: 2px !important;
    }
    @media (max-width: 520px) {
      ${root}[data-layout="bar"] {
        grid-template-columns: minmax(0, 1fr);
        grid-template-areas: "head" "stat" "btn";
      }
    }
  `;

  const compactCss = `
    ${root}[data-layout="compact"] {
      grid-template-columns: minmax(0, 1fr) auto;
      grid-template-areas: "head head" "stat btn";
      gap: 8px 12px;
    }
    ${root}[data-layout="compact"] > #generic-connection-status {
      flex-direction: column !important; flex-wrap: nowrap; gap: 2px !important;
    }
    ${root}[data-layout="compact"] #generic-upload-button { padding: 9px 14px !important; font-size: 13px !important; }
  `;

  // One row sized to its content, for a page's own toolbar or flex row. The
  // version badge goes too, and long status text is cut rather than wrapped.
  const inlineCss = `
    ${root}[data-layout="inline"] {
      width: auto !important; flex: 0 1 auto; min-width: 0; align-self: center;
      grid-template-columns: auto minmax(0, auto) auto;
      grid-template-areas: "head stat btn";
      gap: 0 10px; white-space: nowrap;
    }
    ${root}[data-layout="inline"] #${integrationId}-ui-header [id$="-version-badge"] { display: none !important; }
    ${root}[data-layout="inline"] #${integrationId}-uploader-title { font-size: 14px !important; }
    ${root}[data-layout="inline"] #${integrationId}-ui-header > div > div { gap: 4px !important; }
    ${root}[data-layout="inline"] #${integrationId}-settings-button { padding: 2px 4px !important; font-size: 12px !important; }
    ${root}[data-layout="inline"] > #generic-connection-status {
      flex-direction: column !important; flex-wrap: nowrap; gap: 0 !important; overflow: hidden;
    }
    ${root}[data-layout="inline"] > #generic-connection-status > * {
      font-size: 11px !important; line-height: 14px; overflow: hidden; text-overflow: ellipsis;
    }
    ${root}[data-layout="inline"] #generic-upload-button { padding: 7px 10px !important; font-size: 13px !important; }
  `;

  const layoutCss = { bar: barCss, compact: compactCss, inline: inlineCss };
  addStylesheet(`${containerId}-layout-style`, shared + layoutCss[layout], target);
}
