# WaffleMC website

A small website for the WaffleMC Minecraft Lifesteal server: static pages plus a zero-dependency Node.js store backend and a Paper plugin for automatic rank delivery. Deep dark-mustard palette, colourful cards, supplied Minecraft emoji artwork, floating waffle decorations, no framework.

See [`docs/RANK_DELIVERY.md`](docs/RANK_DELIVERY.md) for the complete purchase-to-rank setup.

## Pages

- `index.html` - home: dark mascot hero (rich near-black mustard backdrop, waffle decorations, floating emoji artwork, logo, server IP copy button, Discord block), Lifesteal intro with colour-accented fact cards, three how-to-join steps, three link cards, CTA band
- `store.html` - six ranks (Lord, Hero, Warlord, Noble, Patron, Patron+), each with its own accent colour and matching rank emoji, plus a checkout dialog (Minecraft username, Easypaisa or card, USD price with PKR conversion)
- `rules.html` - server rules in five tone-coloured sections with a sticky "On this page" nav
- `about.html` - Lifesteal introduction, a waffle-pattern brand card, three key-value cards and a gold CTA band

## Navigation

Every page uses the same transparent header over the dark hero: **Home, Rules, Store, About**, each with a small Lucide icon and an animated underline on the active page. Vote, Map, Apply and Staff are intentionally not in the navigation because those pages or sections are not implemented. Once the page is scrolled or the mobile menu is open, the header turns solid dark brown with light text.

## Structure

```
assets/
  css/styles.css   design tokens, components, decorations, animations, responsive styles
  js/main.js       copy IP, mobile menu, header state, rank dialog, scroll reveal
  js/store.js      checkout dialog: create order, show PKR conversion
  fonts/           self-hosted Sora + Inter (latin variable subsets)
  img/             optimized logo, favicon and supplied emoji PNGs (img/emojis)
server/            Node.js store backend (orders, payments, delivery, admin)
minecraft-plugin/  WaffleMCBridge Paper plugin (Maven project)
dist/              compiled WaffleMCBridge.jar
docs/              rank delivery setup and deployment guide
Icon/              original supplied branding (left untouched)
```

## Design

- Palette: base `#241B0D`, secondary `#302312`, cards `#382B18` (hover `#43331D`), mustard `#D6AC42`, golden accent `#E9BB55`, soft gold `#F2D488`, warm text `#FFF9E9`, secondary text `#D9C9A9`, muted text `#B3A07E`, lines `#574623`
- Colour-coded cards: every step, fact, link card, rank card, rule group and value card has its own accent tone (heart red, rust/orange, blue, teal, green, purple, burgundy) via `.tone-*` classes, with a thin accent top/left edge and tinted dark surface
- Solid colours only: no gradients anywhere, and shadows stay subtle and solid
- Icons: the supplied PNG emoji artwork from `assets/img/emojis/` is used for the hero decorations, fact cards, steps, link cards, rank cards, rule groups, value cards, CTA sprinkles and footer headings. Where no supplied emoji fits, a clean Lucide interface icon is used instead. No default Unicode emojis are used.
- Waffle decorations: each page has a fixed layer of 14 scattered, rotated, dimensional rounded-square waffle tiles plus a hero cluster, softly floating behind the content. They collapse to the most interesting few on smaller screens and never cause horizontal scroll.
- Motion: staggered hero entrance, animated nav indicator, card hover lift/shadow, icon micro-motion, floating tiles/emojis, scroll-reveal for sections and cards, gentle button press feedback and fade transitions between pages (where the browser supports View Transitions). All motion respects `prefers-reduced-motion`; content stays visible without JavaScript.
- Fonts are self-hosted; the site makes no external requests at runtime
- Only the logo/favicon images and the supplied emoji PNGs are used, so there is no banner background image

## Preview

Open `index.html` directly for the static pages. For the store checkout, admin panel and rank delivery, run the backend (Node.js 24+):

```powershell
cd server
node src/index.js
```

Then visit `http://localhost:3000`. With `PAYMENT_PROVIDER=mock` (default in development) the checkout simulates a payment so you can test delivery end to end without gateway credentials. Copy `.env.example` to `.env` and fill in the values first; see `docs/RANK_DELIVERY.md`.

## Deploy

- **Website + backend:** run `server/src/index.js` on a Node.js host behind HTTPS (it also serves the static pages). Upload the project with `index.html` at the root.
- **Minecraft server:** install `dist/WaffleMCBridge.jar` and LuckPerms, then set the website URL, server ID, shared secret and rank group mapping in `plugins/WaffleMCBridge/config.yml`. The plugin polls outward over HTTPS; no port or firewall change is needed.
- No npm dependencies and no build step are required for the backend. The plugin is rebuilt with Maven (`minecraft-plugin/pom.xml`).

## Placeholders to replace

- **Discord invite**: `https://discord.gg/wafflemc` is a placeholder. Replace it with the real WaffleMC invite in `index.html`, `about.html`, `store.html`, `rules.html` and the header/footer of each page.
- **Payments**: the backend ships with a development mock and Easypaisa/Stripe adapters. Real merchant credentials and approval are required before going live (see `docs/RANK_DELIVERY.md`).
- **Rules copy**: the rules are generic server rules written for launch; edit `rules.html` if WaffleMC's actual rules differ.

## Assets

The supplied `Icon/logo.png` and `Icon/banner.png` were kept as-is. Optimized copies in `assets/img/` are limited to the trimmed logo and 64px favicon. The banner image is not used on the site; the old generated WebP banner variants were removed.
