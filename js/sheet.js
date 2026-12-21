// sheet.js - the one sheet every way of getting a charger's price shows in:
// Find nearby price's question, list and errors (nearImport.js) and the
// preview a price is checked and applied in (pricePreview.js). It is open
// while any of its parts shows, or while `busy` (finding where the user is).

import { $ } from "./ui.js";

export function syncSheet(busy = false) {
  const sheet = $("priceSheet");
  const want = busy || Boolean(sheet.querySelector(".sheet__part:not([hidden])"));
  if (want === sheet.hasAttribute("open")) return;
  // Without <dialog> (before Firefox 98, Safari 15.4) the open attribute still
  // shows it, as a plain panel rather than a modal.
  if (want) {
    if (typeof sheet.showModal === "function") sheet.showModal();
    else sheet.setAttribute("open", "");
  } else if (typeof sheet.close === "function") sheet.close();
  else sheet.removeAttribute("open");
}
