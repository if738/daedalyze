# The website and the README show both answers about one skill

- The card of `dz prove` for `test-driven-development` says "helps". The [run with hidden tests](2026-12-28-script-measurement.md) showed no
  difference, but only a list further down the README said so. Now both stand together, on the website and under the card in the README.
- The texts say why they differ: the judge asked for a test, the hidden tests asked whether the code is right.
- Both also say that your own tests can grade a result, not only a model.
- How it was checked: the site was built, and the section was looked at in a wide and a narrow window. `biome check` passes. `pnpm check` was not run.
- Left: the demo does not show a comparison with a component and without it.
