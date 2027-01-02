# Should I Charge My Car?

**[Try it live &rarr;](https://shouldichargemycar.com)**

A dead-simple calculator that answers two questions at the charger: **what are you really paying per kWh**, and **is charging actually cheaper than just burning gas right now?**

The price on the charger is rarely the whole bill. Session fees, hourly fees and tax add up, and public charging (or a pricey home rate) can easily cost more per mile than gas. Enter your car, what the charger costs, and the local gas price, and you get what you really pay per kWh, a clear verdict, the break-even price, and how much you save or overpay. Built to check on your phone while you're standing at the charger.

<p align="center">
  <img src="screenshots/verdict-charge-it.png" width="250" alt="Charge it verdict on flat pricing: like $1.78/gal gas, 54% cheaper" />
  &nbsp;
  <img src="screenshots/charge-briefly.png" width="250" alt="Charge briefly verdict on by-duration pricing: the best value is a short charge before the rate climbs past gas" />
  &nbsp;
  <img src="screenshots/verdict-use-gas.png" width="250" alt="Use gas verdict on time-of-day pricing: charging now costs more than gas, cheaper after 9 PM" />
</p>

<p align="center"><sub>Left to right: a clear win on flat pricing, a short-charge sweet spot on by-duration pricing, and a &ldquo;wait for off-peak&rdquo; call on time-of-day pricing.</sub></p>

## How to use it

1. **Pick your car.** Search 176 plug-in hybrid models, or choose &ldquo;My own car&rdquo; to enter your own numbers for any car.
2. **Enter the local gas price.** What you&rsquo;d pay at the pump right now.
3. **Enter what the charger costs.** The $/kWh shown on the charger. Not a flat rate? Switch to time-of-day or by-duration pricing, and add any session, per-hour, or tax fees the screen lists. Or tap **Read a screenshot** and pick a screenshot (or paste one anywhere on the page) of the charger app's price screen: the app reads it on your phone, shows what it found, and fills the fields when you tap Apply.
4. **Read the verdict.** Charge it, Toss-up, Use gas, or Charge briefly, with what you really pay per kWh, the break-even price, and how much you save or overpay per mile.

That&rsquo;s it. Your cars, the gas price and your settings save on your device, so next time it&rsquo;s glance-and-go, even offline. The battery sliders and the charger&rsquo;s rate, fees and speed start fresh each visit, since those are facts about the stop you&rsquo;re at. At the next stop, **New charger** clears the last charger&rsquo;s details in one tap.

## What it does

- Gives a clear verdict at a glance: **Charge it**, **Toss-up**, **Use gas**, or **Charge briefly**.
- Shows what you really pay per kWh once session fees, hourly fees and tax are in, and what the whole charge costs, even before you enter a gas price.
- Calculates the break-even charging price: the highest $/kWh at which charging still beats gas for your car.
- Puts it in plain terms, e.g. "like $1.78/gal gas, 54% cheaper."
- Estimates how long to charge to your target level, and the range you add.
- Handles real charger pricing: flat, time-of-day (peak/off-peak), or by-duration tiers, plus one-time session fees, a minimum or maximum cost per session, per-hour connected-time fees, and percentage sales taxes.
- Reads the price off a screenshot of a charger app's price screen (tested on ChargePoint's) or pasted text, on your phone. It fills what it can map exactly and lists the rest (idle fees, member prices, prices for some days only) instead of guessing. A charger's minimum and maximum per session go in Minimum cost and Maximum cost under Fees, where you can change them. A short charge is priced at the minimum and a long one at the maximum. The reader downloads about 7 MB the first time; the app keeps it for offline use and tells you when it hasn't yet. Pasted text works offline from the start.
- **Finds the price nearby** at ChargePoint chargers in the US and Canada, and at the other networks' chargers ChargePoint lists in the US: tap **Find nearby price**, agree to send your approximate location, and pick your charger from the list. Pasting a ChargePoint station link (`https://driver.chargepoint.com/stations/…`) looks up that one charger after you say yes. It asks how you start a charge (ChargePoint app or card, a bank card, or another network), since that changes ChargePoint's fees, and fills only what it can map exactly. A price it can't hold, such as parking charged at some hours only, is named on the result, which shows a subtotal without a verdict until you add that price or say it doesn't apply.
- Shows **where to charge** on a map: ChargePoint chargers around you in the US and Canada, each pin saying how charging there compares with gas for your car (−38% is cheaper than gas, +12% pricier, ≈ a toss-up, ⏱ worth it for a short stop). The colors run as one scale: the darker the green, the cheaper; toss-ups are the pale middle; reds are quieter tints that deepen the pricier they get, and dim on the dark map. The filter panel's key says what each sign and color means. It shows every charger at first; a filter shows only the ones worth charging at, 25%+ or 50%+ cheaper, free only, or your own percentage, and remembers your choice. While a filter hides some, the filter button turns green and each filter on shows as a chip you can tap to take it off. The list sorts by Recommended (chargers worth it with nothing nearer as cheap come first, then the other worth-it ones, then toss-ups, then pricier ones, and any with no price yet last), Cheapest or Closest. Tap a pin for the same result card as the calculator, where the price came from (live, or saved on your phone, with a button to check it live), and directions in Google Maps, Apple Maps or, on Android, your other map apps. The charger you open stays marked on the map, bigger and named, until you tap the map or search again; the map stays clear around its card, and a tap on the map closes the card. On a phone the map fills the screen and the list is a sheet over it, low (down to the best charger), half or whole: tap its grip or drag it; laptops show the list beside the map. The filter and the sort sit at the top of the list, and the map keeps only small zoom and location buttons. Type an address, city or ZIP code to look somewhere else; zoomed out, each area shows how many of its chargers pass your filter, and new prices are checked only once you zoom back in (a phone, whose map shows less ground, checks one zoom step further out); a button on the map says so and zooms back in with one tap. A blue dot marks where you are, and the button under the zoom buttons brings the map back to you and searches there. Prices are checked first where the charger's starting price on ChargePoint's map beats gas; one whose starting price, before any fee, is already pricier than gas shows that as its estimate and is checked only when you tap it. If ChargePoint says it's busy, the map waits 5 seconds and tries again, then 10, before it gives up. Prices it finds stay on your phone for up to 100 days, so the map shows them at once next time.
- Includes **other networks** in the US: Blink, FLO, EV Connect, EvGateway and OBE Power chargers that ChargePoint lists beside its own. They sit on the same map and nearby list, each named with its network, and the map's filter panel can take them off the map. The price is the one ChargePoint lists, for paying with its app; the network's own app may charge something else. Only a plain price per kWh gets a verdict there, because ChargePoint's copy of these networks' hourly prices and "free" is often wrong. For those the app shows what's listed and leaves the verdict out.
- Finds the **sweet spot** when charging gets pricier the longer you go: how long to charge for the best deal, with a "Charge for" slider to price partial charges.
- Includes 176 plug-in hybrid models from the US EPA (2012 to 2026), searchable, or enter your own numbers for any car.
- **Saves up to 5 cars**, each with its own nickname and its own numbers. Useful for a two-car household, or for one car you drive two very different ways.
- Supports US, UK, and metric units (L/100km or km/L), and 12 currencies.
- Saves your cars on your device and works offline (installable PWA).
- Comes with [short guides](https://shouldichargemycar.com/guides/) that show the math: what a charge costs, when charging beats gas, EV vs gas per mile, and what public charging fees add per kWh.

## How it works

Charging is worth it when it costs less per mile than gas.

- Gas cost per mile = gas price / MPG
- Electric cost per mile = charger price / miles per kWh

Set them equal and you get the break-even charging price:

```
break-even $/kWh = gas price x (miles per kWh / MPG)
```

Below that, charging wins; above it, gas is cheaper. That is the whole idea. Everything else is just accounting for charger pricing schemes, which rarely keep it that simple.

## Run locally

No build step, no dependencies:

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

The app itself has no dependencies. The checks use two development tools,
Biome and Playwright, pinned in `package.json`. From the repo root:

```sh
npm ci                                            # install the dev tools
npm test                                          # unit tests
npm run lint                                      # Biome: lint and formatting check
npm run format                                    # Biome: rewrite files in the house style
npx playwright-core install --only-shell chromium # once, for the browser tests
npm run e2e                                       # browser tests (e2e/), in headless Chromium
```

Pull requests run all of these in CI (`.github/workflows/check.yml`), and a
push to `main` deploys only after they pass.

The map's place search goes through a small Cloudflare Worker in `worker/`
(its own Wrangler, pinned in `worker/package.json`). A push to `main` publishes
it after the checks pass, using the repo's `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` secrets. To try it locally:

```sh
cd worker && npm ci   # install Wrangler
npm run dev           # run it on http://127.0.0.1:8787, no login needed
```

## Tech

Vanilla HTML, CSS, and JavaScript (ES modules). No framework, no build, no backend apart from the place search's Worker. Installable offline PWA, hostable free on GitHub Pages.

### Code layout

Plain functions in ES modules, no classes:

- **Rules**, tested in `test/` without a browser: the cost math (`calc.js`), units, storage, the car dataset and saved cars (`cars.js`, `myCars.js`), what the result card and saved-car controls show (`cardUi.js`, `myCarsUi.js`), and price reading (`priceText.js`).
- **Components**: a function wires one piece of the page and returns a small handle, as `createDropdown` (`dropdown.js`) and `initCarPicker` (`carPicker.js`) do.
- **On-demand features**: screenshot reading (`shotImport.js`), station prices (`nearImport.js`) and the price map (`mapView.js`, with Leaflet from `vendor/leaflet/`) load on their own, so a failure there leaves the calculator working. The pricing behind the result card is `chargeResult.js`, shared by the calculator and the map; the map's own rules are `stationArea.js` (and `startPrice.js`, what a charger's starting price says before its own lookup), and the prices it keeps on the phone, `priceCache.js`.
- **`main.js`** reads the form, runs the rules, paints the result, and wires the events.

Two rules come from the offline service worker, and `test/assets.test.mjs` checks the first:

1. Every file the app loads is listed in `service-worker.js` (`ASSETS`) and in `js/updateWatch.js` (`REFRESH_FILES`).
2. New exports go in a new file. On a weak signal the worker can serve one module fresh and another from an older cache, and a named import the older file lacks stops the app.

Designed and built with [GitHub Copilot](https://github.com/features/copilot).

## Car data

MPG and electric-efficiency figures come from the US DOE/EPA at [fueleconomy.gov](https://www.fueleconomy.gov), the same source as window-sticker ratings. They are estimates, and every field is editable, so you can use your own numbers.

## Disclaimer

The results are estimates, not promises. Car figures come from EPA tests, and real efficiency changes with weather, speed, and how you drive. Charger prices and fees change too, so a price you typed, read from a screenshot or looked up can be out of date. This is a free tool to help you compare, not financial advice, and you use it at your own risk.

## Privacy

Your car, gas price and settings are saved on your device (`localStorage`). The charger prices you type aren't saved or sent anywhere. A screenshot you read is read on your phone by an OCR engine this site serves ([Tesseract.js](https://github.com/naptha/tesseract.js), in `vendor/tesseract/`); the image is never uploaded.

**Find nearby price** asks before it sends your location or the charger you pick. If you agree, it sends your location, rounded to about 100 m, to ChargePoint's US and Canadian map servers (`mc-us.chargepoint.com`, `mc-ca.chargepoint.com`), and picking a charger sends that charger's number. Other networks' chargers come from ChargePoint too, so nothing is sent to those networks. A pasted ChargePoint link sends only that charger's number, after you say yes. ChargePoint also sees your internet address and this site's name, as with any web request; no login, cookie or referring page is sent. Your agreement is kept on this device in its own key, until you tap **Stop using my location** or **Reset everything**. The price of a charger you pick from the list is kept on this device too, for up to 100 days, so the map and a later look can use it if ChargePoint doesn't answer or the phone is offline; **Stop using my location** deletes it. A pasted link's price isn't kept. Stopping clears this app's agreement only: your browser's own location permission for the site is separate, in its site settings. The analytics count only that the button was tapped (even if you then say no), that chargers were found, and that a price was applied or undone; never your position, a charger or a price.

**The price map** asks before it sends where you look, what you search for or which chargers you look up. If you agree, the map's pictures come from OpenStreetMap's tile servers (`tile.openstreetmap.org`), which see the area you look at, your internet address and this site's name, under the [OpenStreetMap Foundation's privacy policy](https://osmfoundation.org/wiki/Privacy_Policy). A place you type and tap **Find** on goes through this site's small Cloudflare service (`places.shouldichargemycar.workers.dev`, code in `worker/`), which lines up everyone's searches and passes only the typed text to OpenStreetMap's place search (`nominatim.openstreetmap.org`) under the same policy. Cloudflare sees your internet address; the service keeps recent places in memory only, never with who typed them. Each search sends the map's area, rounded to about 100 m, and your filters for free chargers, available chargers, accessible parking, J1772 plugs and other networks to ChargePoint's map servers, and then the numbers of up to 100 chargers in it to look up their prices; **Check more prices** or tapping a charger sends more. The prices it looks up are kept on this device for up to 100 days, compressed, in their own key (`priceCache.js`), so the map shows them at once next time and asks ChargePoint again only for chargers with no saved price, or when you check one live; **Find nearby price** keeps the prices of chargers picked from its list there too. No saved price is ever sent anywhere, to this site or anyone else. Your agreement and your filter choices are kept in their own keys too, never a place. The analytics count only that the map was opened (even if you then say no), that it started, that it showed a price, that its list was pulled up on a phone, that **Zoom in to check prices** was tapped and that Directions was tapped; never a place, a charger or a price. If you open directions, the map app you choose gets the charger's location. Your agreement and the saved prices stay until you tap **Turn off the price map** on the map, and your filter choices until you tap **Reset everything**, which clears all of it; **Stop using my location** also deletes the saved prices.

The hosted version uses [GoatCounter](https://www.goatcounter.com) for anonymous, cookieless analytics: page views plus a few categorical usage events (e.g. whether a verdict was shown, which pricing mode was used, whether a car was saved, whether a feature was used), never your actual numbers and never the names you give your cars. When something breaks it also counts an alarm: which part of the app failed (for an unexpected error, which of this site's files and line), or that ChargePoint said it was busy or its map's older price list stopped answering; never the error's text. GoatCounter works out your country from your internet address, and your state or region if you're in the US, Russia or China; it doesn't store the address itself. Its script also sends the page's address (including anything after a `?`), the page you came from and your screen width. No personal data, no cross-site tracking, and it never counts local dev. To stop it counting your visits in a browser, open the site with `#toggle-goatcounter` at the end of the address.

## License

[GNU AGPL-3.0](LICENSE). Free to use, modify, and share; derivatives stay open under the same license, and a hosted modified version must offer its source to users.
