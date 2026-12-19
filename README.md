# PH eShop deals

A page for browsing the Philippine Nintendo eShop, with the filters the store leaves out. It also covers the US, Japan and Singapore eShops, which many Filipino players used before the PH store opened in November 2026 and still have accounts in:

- switch between the Philippine, US, Japan and Singapore stores; prices are shown in each store's own currency

- show games on sale, games at their normal price (no discount), or all games
- sort by popularity, biggest discount, lowest price, sale end date, release date or title
- one-tap price filters: ₱300, ₱500 and ₱1,000 and under in the PH store ($5/$10/$20 in the US, ¥500/¥1,000/¥2,000 in Japan, S$5/S$10/S$20 in Singapore)
- filter by minimum discount, genre and platform (Switch or Switch 2)
- search by game or publisher (in the Japan store, by English or Japanese title)

Your filter choices and store are saved in your browser, and the store is in the address (`?store=us`, `?store=jp`, `?store=sg`) so you can share a link to it. Clicking a game opens its page in that store.

Paying in another region's store: a card issued in the Philippines is declined on US and Japan accounts (Japan has taken only Japanese cards since March 2025), so those stores are paid with their own eShop gift cards. The page shows a note about this when you pick one of them.

## Running it

You need Node.js 18 or newer (https://nodejs.org). There's nothing else to install.

```
node eshop-ph.mjs
```

Then open http://localhost:8787. The first start takes about 20 seconds while it downloads the PH catalogue. Another store downloads the first time you pick it: about 20 seconds for Singapore, and a minute or two for the US and Japan, which have far more games. Each store is saved to `games-<store>.json` (`games-ph.json`, `games-us.json`, …) and refreshed every 3 hours, or when you click "Refresh prices".

Use another port with `PORT=9000 node eshop-ph.mjs`. To update the files without starting the page, run `node eshop-ph.mjs --build` (all stores, about 4 minutes) or name the stores: `node eshop-ph.mjs --build ph,sg`.

## Where the data comes from

- **Philippines, Singapore and Japan**: games, prices and sale dates come from the game lists that Nintendo's Asian websites load (`search.nintendo.jp/nintendo_soft_ph`, `nintendo_soft_sg` and `nintendo_soft`). The sale prices and end dates match Nintendo's own price service. These lists give times in Japan time, whatever the store, and the page converts them: PH and SG sales end at 23:59 Philippine time.
- **US**: the search index behind Nintendo's US online store (nintendo.com/us/store), which includes prices, sale end dates and the store's own popularity ranking. It returns at most 1,000 games per query, so the script splits the catalogue by price and age rating to read all of it.
- **English titles in the Japan store**: Japan's list has Japanese titles. Each game takes its English title from the Singapore store, or else the European one, matched by product code. Games sold only in Japan usually have no English title and keep their Japanese one.
- **Popularity**: the Asian stores don't publish a ranking. Each game is matched to its download rank in Nintendo's European eShop, first by product code and then by title, and numbered within that store's catalogue (#1 is the most downloaded). In December 2026 the European store stopped listing a rank or product code for many games, so only about half of PH games match now (it was about 94%). Games with no match have no rank and sort last. This shows what sells well overall, not what sells in the Philippines. The US store uses its own ranking.

This is an unofficial tool. Nintendo can change these services at any time, which would break it. Check the price in the eShop before you buy.

## Why it runs on your computer

Nintendo's servers don't allow other websites to read their data from a browser, so a page on its own can't load the prices. The script fetches the data and serves the page to you locally.

## The public site

`.github/workflows/pages.yml` rebuilds the `games-<store>.json` files and publishes the page to GitHub Pages every day at 01:20 Philippine time, just after sales change over. If one of the US, Japan or Singapore stores can't be downloaded, the others are still published and the run shows a warning; only a failed PH download stops the run. It also runs on every push to `main`, and you can start it by hand from the Actions tab ("Run workflow").

The site is served at `eshopphdeals.<your domain>`. That needs:

1. Settings → Pages → Build and deployment → Source: **GitHub Actions**.
2. Settings → Pages → Custom domain: `eshopphdeals.<your domain>`, then tick "Enforce HTTPS" once it's offered.
3. At your DNS provider, a CNAME record from `eshopphdeals` to `apajuan.github.io`.

GitHub pauses scheduled workflows in a public repo after 60 days with no commits. If the prices stop updating, open the Actions tab and re-enable the workflow.
