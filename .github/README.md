<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../docs/public/nameplate-night.svg">
  <img src="../docs/public/nameplate-day.svg" alt="Upstairs. Every active satellite above a spot you choose." width="900">
</picture>

[![Rust](../docs/public/badges/rust.svg)![version](https://img.shields.io/badge/dynamic/toml?url=https%3A%2F%2Fraw.githubusercontent.com%2FJybbs%2Fupstairs%2Fmain%2F.mise%2Fconfig.toml&query=%24.tools.rust.version&style=for-the-badge&label=&color=0a4a47)](https://www.rust-lang.org/)
[![Coverage](../docs/public/badges/coverage.svg)![percent](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fupstairs.fyi%2Fcoverage.json&query=%24&suffix=%25&style=for-the-badge&label=&color=0a4a47)](https://github.com/Jybbs/upstairs/actions/workflows/deploy.yml?query=branch%3Amain)
[![Docs](../docs/public/badges/docs.svg)![Docs](https://img.shields.io/badge/Docs-0a4a47?style=for-the-badge)](https://upstairs.fyi/)

</div>

---

## 🛰️ About

***Upstairs*** counts every active satellite above a spot chosen on a terrain map, lists the passes crossing its sky, and plays them through a window of time. The reader's browser calculates each position through the [`sgp4`](https://docs.rs/sgp4) crate compiled to [WebAssembly](https://webassembly.org/), and [MapLibre](https://maplibre.org/) draws the terrain map beneath the satellites. [Method](https://upstairs.fyi/method/) sets out the calculation, and [Data](https://upstairs.fyi/data/) the orbits it reads and where each comes from.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="reel-night.gif">
  <img src="reel-day.gif" alt="Satellites cross the sky over Boston on the home map as time runs fast, and the count of those above the spot rises and falls." width="100%">
</picture>

---

## 📍 Start Here

<p align="center">
<a href="https://upstairs.fyi/guide/"><picture><source media="(prefers-color-scheme: dark)" srcset="../docs/public/start/guide-night.svg"><img src="../docs/public/start/guide-day.svg" alt="Guide" width="260" height="132"></picture></a>
<a href="https://upstairs.fyi/method/"><picture><source media="(prefers-color-scheme: dark)" srcset="../docs/public/start/method-night.svg"><img src="../docs/public/start/method-day.svg" alt="Method" width="260" height="132"></picture></a>
<a href="https://upstairs.fyi/data/"><picture><source media="(prefers-color-scheme: dark)" srcset="../docs/public/start/data-night.svg"><img src="../docs/public/start/data-day.svg" alt="Data" width="260" height="132"></picture></a>
</p>

The [map](https://upstairs.fyi/) itself is the site's home page, and [CONTRIBUTING.md](CONTRIBUTING.md) lists the tasks, the checks a pull request passes, how a push to `main` deploys, and the labels an issue carries.

---

## ⌨️ Quickstart

`mise run catalog` downloads from [Space-Track](https://www.space-track.org/) with the login `mise run catalog:login` saves, and stops where none is saved. Space-Track approves a new account before it can log in, so register one first, as [The Catalog Service](CONTRIBUTING.md#the-catalog-service) in CONTRIBUTING.md sets out.

[mise](https://mise.jdx.dev/) installs every tool `.mise/config.toml` pins, so once [mise itself is installed](https://mise.jdx.dev/getting-started.html), these commands clone the repository, install its tools and packages, save a Space-Track login, download the catalog, and serve the site locally:

```bash
git clone https://github.com/Jybbs/upstairs.git
mise trust upstairs
mise -C upstairs install
cd upstairs
mise run catalog:login
mise run catalog
mise serve
```

---

## ©️ Attribution

*Upstairs* is released under the MIT License, which [`LICENSE`](../LICENSE) carries. The map and the orbits come from data whose terms require the credits below, and each seal opens its source's notice and license on [Data](https://upstairs.fyi/data/#credits).

<p align="center">
<a href="https://upstairs.fyi/data/#credits-osm"><picture><source media="(prefers-color-scheme: dark)" srcset="../docs/public/seals/osm-night.svg"><img src="../docs/public/seals/osm-day.svg" alt="OpenStreetMap" width="94"></picture></a>
<a href="https://upstairs.fyi/data/#credits-omt"><picture><source media="(prefers-color-scheme: dark)" srcset="../docs/public/seals/omt-night.svg"><img src="../docs/public/seals/omt-day.svg" alt="OpenMapTiles" width="94"></picture></a>
<a href="https://upstairs.fyi/data/#credits-tt"><picture><source media="(prefers-color-scheme: dark)" srcset="../docs/public/seals/tt-night.svg"><img src="../docs/public/seals/tt-day.svg" alt="Terrain Tiles" width="94"></picture></a>
<a href="https://upstairs.fyi/data/#credits-st"><picture><source media="(prefers-color-scheme: dark)" srcset="../docs/public/seals/st-night.svg"><img src="../docs/public/seals/st-day.svg" alt="Space-Track" width="94"></picture></a>
</p>
