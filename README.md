# PH eShop deals

A page for browsing the Philippine Nintendo eShop, with the filters the store leaves out:

- show games on sale, games at their normal price (no discount), or all games
- sort by popularity, biggest discount, lowest price, sale end date, release date or title
- one-tap price filters: ₱300 and under, ₱500 and under, ₱1,000 and under
- filter by minimum discount, genre and platform (Switch or Switch 2)
- search by game or publisher

Your filter choices are saved in your browser. Clicking a game opens its page in the eShop.

## Running it

You need Node.js 18 or newer (https://nodejs.org). There's nothing else to install.

```
node eshop-ph.mjs
```

Then open http://localhost:8787. The first start takes about 20 to 30 seconds while it downloads the catalogue. After that the data is saved to `games.json` and refreshed every 3 hours, or when you click "Refresh prices".

Use another port with `PORT=9000 node eshop-ph.mjs`. To update `games.json` without starting the page, run `node eshop-ph.mjs --build`.

## Where the data comes from

- **Games, prices and sale dates** come from the game list that Nintendo's Philippine website loads (`search.nintendo.jp/nintendo_soft_ph`). The sale prices and end dates match Nintendo's own price service.
- **Popularity**: the PH store doesn't publish a ranking. Each game is matched to its download rank in Nintendo's European eShop, first by product code and then by title, and numbered within the PH catalogue (#1 is the most downloaded). About 94% of PH games match. Games with no match have no rank and sort last. This shows what sells well overall, not what sells in the Philippines.

This is an unofficial tool. Nintendo can change these services at any time, which would break it. Check the price in the eShop before you buy.

## Why it runs on your computer

Nintendo's servers don't allow other websites to read their data from a browser, so a page on its own can't load the prices. The script fetches the data and serves the page to you locally.

## The public site

`.github/workflows/pages.yml` rebuilds `games.json` and publishes the page to GitHub Pages every day at 01:20 Philippine time, just after sales change over. It also runs on every push to `main`, and you can start it by hand from the Actions tab ("Run workflow").

The site is served at `eshopphdeals.<your domain>`. That needs:

1. Settings → Pages → Build and deployment → Source: **GitHub Actions**.
2. Settings → Pages → Custom domain: `eshopphdeals.<your domain>`, then tick "Enforce HTTPS" once it's offered.
3. At your DNS provider, a CNAME record from `eshopphdeals` to `apajuan.github.io`.

GitHub pauses scheduled workflows in a public repo after 60 days with no commits. If the prices stop updating, open the Actions tab and re-enable the workflow.
