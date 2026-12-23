// errorAlarm.js - the analytics name for an uncaught error: which of this
// site's own modules threw it and on which line, as error-<module>-<line>,
// never the message. null for anything else (another site's script, an
// extension, an inline handler, a vendor file); track() refuses null.

// Every module main.js reaches (test/assets.test.mjs keeps it so): a name made
// only from this list and a line number can't carry anything the user typed.
export const ALARM_MODULES = [
  "analytics",
  "calc",
  "carPicker",
  "carSearch",
  "cardUi",
  "cars",
  "chargeResult",
  "chargepoint",
  "consent",
  "currency",
  "dropdown",
  "editorRows",
  "errorAlarm",
  "main",
  "mapPrefs",
  "mapView",
  "myCars",
  "myCarsUi",
  "nearImport",
  "priceCache",
  "pricePreview",
  "priceText",
  "screenshotOcr",
  "sheet",
  "shotImport",
  "startPrice",
  "stationArea",
  "stationPrice",
  "storage",
  "theme",
  "ui",
  "units",
  "updateWatch",
];

export function errorAlarm(filename, line, origin = globalThis.location?.origin) {
  try {
    const url = new URL(filename);
    const name = /\/js\/(?:providers\/)?([A-Za-z]+)\.js$/.exec(url.pathname)?.[1];
    if (url.origin !== origin || !ALARM_MODULES.includes(name)) return null;
    if (!Number.isInteger(line) || line < 1 || line > 99999) return null;
    return `error-${name.toLowerCase()}-${line}`;
  } catch {
    return null;
  }
}
