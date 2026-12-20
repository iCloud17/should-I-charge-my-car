// currency.js - currency symbols and price text shared by the screenshot reader
// and the station lookup.

// The calculator's symbol for each ISO code a price can name.
export const SYMBOL_OF_ISO = {
  USD: "$",
  CAD: "C$",
  AUD: "A$",
  BRL: "R$",
  EUR: "€",
  GBP: "£",
  CHF: "Fr",
  JPY: "¥",
  INR: "₹",
  KRW: "₩",
  SEK: "kr",
  NOK: "kr",
  DKK: "kr",
  RUB: "₽",
};

// A price as the user would write it: cents, or a third decimal where the price
// has one ("$0.30", "$0.275"), since rounding a listed price misstates it.
export function moneyText(cur, n) {
  const cents = Math.abs(Math.round(n * 100) - n * 100) < 1e-6;
  return `${cur}${cents ? n.toFixed(2) : String(Math.round(n * 1000) / 1000)}`;
}
