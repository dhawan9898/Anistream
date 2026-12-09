// Gives the node test runner the DOMParser the browser/WebView provides, so the HTML parsers can be
// tested against fixture markup. Import this before the module under test.
import { DOMParser } from 'linkedom';

(globalThis as { DOMParser?: unknown }).DOMParser = DOMParser;
