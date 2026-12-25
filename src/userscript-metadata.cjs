// Generates userscript metadata block at build time.
// Version is read from scriptInfo.json — do NOT hardcode a version here.

const scriptInfo = require('./scriptInfo.json');

function generateMetadata(_buildType = 'local') {
  // Use shared constants
  const { version, gistUrl } = scriptInfo;

  // Always include update URLs pointing to the Gist
  const downloadUrl = gistUrl;
  const updateUrl = gistUrl;

  const downloadLine = `// @downloadURL  ${downloadUrl}\n`;
  const updateLine = `// @updateURL    ${updateUrl}\n`;

  // @run-at document-start lets src/index.ts install the Rogers Bank network
  // hooks before the bank page's first API requests. index.ts defers the rest
  // of startup to where document-idle used to run it, on every site.
  return `// ==UserScript==
// @name         Monarch Uploader
// @namespace    https://github.com/meseer/monarch-uploader
// @version      ${version}
// @description  Upload Questrade, CanadaLife, Rogers Bank, Wealthsimple, MBNA, Neo Financial, PC Financial, iA Financial Group, TD Direct Investing, and Webull Canada balance and transactions to Monarch.
// @author       Mykhailo Delegan
// @match        https://myportal.questrade.com/*
// @match        https://app.monarch.com/*
// @match        https://my.canadalife.com/*
// @match        https://selfserve.rogersbank.com/*
// @match        https://my.wealthsimple.com/*
// @match        https://service.mbna.ca/*
// @match        https://member.neofinancial.com/*
// @match        https://secure.pcfinancial.ca/*
// @match        https://clients.ia.ca/*
// @match        https://iac.secureweb.inalco.com/*
// @match        https://webbroker.td.com/*
// @match        https://www.webull.ca/*
${downloadLine}${updateLine}// @grant        GM_addElement
// @grant        GM_deleteValue
// @grant        GM_download
// @grant        GM_getValue
// @grant        GM_listValues
// @grant        GM_log
// @grant        GM_registerMenuCommand
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      api.monarch.com
// @connect      api.questrade.com
// @connect      service.mbna.ca
// @connect      api.production.neofinancial.com
// @connect      app.pcfinancial.ca
// @connect      iac.secureweb.inalco.com
// @connect      webbroker.td.com
// @connect      catrade.wbcasecurities.com
// @connect      fistful.app
// @run-at       document-start
// ==/UserScript==`;
}

module.exports = generateMetadata;
