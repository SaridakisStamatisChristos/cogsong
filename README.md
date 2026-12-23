# Cogsong

**Every link is a machine that plays its own song.**

Type a name and Cogsong builds a music machine from it: a gear train, a pegged drum, tubes of marbles and a row of tuned bars. Press Play and every note you hear is a marble landing on a bar. The same name gives the same machine to everyone, so the link is the whole save file.

![A Cogsong machine with gears, a drum, marbles in tubes and tuned bars](docs/cogsong.png)

## What you can do

- **Name a machine.** The name decides the tune, key, tempo, gears, bar layout and paint.
- **Change the tune.** The drum is shown unrolled: tap a square to add or remove a peg, or drag one with a mouse. Marbles already on their way keep going.
- **Change gears.** Seven gear pairs set the tempo. They all fit the same two shafts.
- **Pull parts out.** Take out the lift and the song slowly runs dry. Take out the middle gear and the drum coasts to a stop while the crank spins free; put it back and the song spins up again.
- **Keep it.** Copy a link to the exact machine, or save a square 60 fps video or a WAV file.

It runs entirely in the browser. There is no server, account, tracking or network request after loading.

## Run it

Needs Node 20.19 or newer.

```sh
npm ci
npm run dev          # http://localhost:5173
npm run build        # static site in dist/
npm run build:single # one self-contained file, dist-single/cogsong.html
```

To put it online with GitHub Pages: set **Settings > Pages > Source** to **GitHub Actions**, then run **Publish site** from the Actions tab.

## How it works

1. **Music.** The composer writes four bars from the seed: chords, a melody picked from 40 drafts, an accompaniment, bass and percussion.
2. **Gears.** The crank turns once a second. Three gear stages slow that to one drum turn per loop, so the tooth counts *are* the tempo.
3. **Early pegs.** Marbles fall from different heights, so each peg sits ahead of its beat by exactly its own marble's fall time.
4. **The marble cycle.** Gate, fall, bounce, pan, lift, rail, tube. A rolling marble takes the first tube whose mouth is clear. Nothing else decides where it goes.
5. **The proof.** Before a machine appears, its cycle is run until its whole state repeats. A repeat with no empty gate on the way means it runs forever without missing a note. An edit that would break that is refused, with the reason.

[docs/DESIGN.md](docs/DESIGN.md) has the details, the measured results and the known limits.

## Tests

```sh
npm run check           # types, unit tests, build
npm run test:e2e        # real browser, desktop and phone sizes
npm run sweep -- 2500   # build and prove 2500 seeds at every tempo
```

For the browser tests, first run `npx playwright install chromium`, or set `CHROMIUM_PATH` to a Chrome you already have.

## License

MIT. Bundled parts keep their own: [mediabunny](https://mediabunny.dev) (MPL-2.0) writes the video files; the typefaces Caprasimo and Albert Sans are under the SIL Open Font License.
