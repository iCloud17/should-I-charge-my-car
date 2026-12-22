# vendor/leaflet

The map library for the charger map. Served from this site, so no other
company learns that the map was opened; only the map tiles come from
OpenStreetMap. Nothing here loads until someone opens the charger map.

| File | From | Version | Licence |
|---|---|---|---|
| `leaflet.esm.min.js` | npm `leaflet` `dist/leaflet-src.esm.js`, minified with esbuild 0.28.2 (`--minify --legal-comments=inline --format=esm`) | 1.9.4 | BSD-2-Clause (`LICENSE-leaflet.txt`) |
| `leaflet.css` | npm `leaflet` `dist/leaflet.css`, unchanged | 1.9.4 | BSD-2-Clause |

The npm tarball was checked against the registry's published integrity
(`sha512-nxS1ynzJOmOlHp+iL3FyWqK89GtNL8U8rvlMOsQdTTssxZwCXh8N2NB3GDQOL+YR3XnWyZAxwQixURb+FA74PA==`).
Leaflet's own `leaflet.js` is a classic script; the module build is used so
it loads with `import()` like the rest of the app. The images the CSS names
(default marker, layers control) are not copied: the map uses neither.

SHA-256:

```
189bb6de567fb3b22700097d57f19b1880a2be2308a5bb31c2f557d4579d8731  leaflet.esm.min.js
a7837102824184820dfa198d1ebcd109ff6d0ff9a2672a074b9a1b4d147d04c6  leaflet.css
```

To update: download the `leaflet` tarball from npm, check its integrity,
minify `dist/leaflet-src.esm.js` the same way, copy `dist/leaflet.css`, and
update the hashes here.
