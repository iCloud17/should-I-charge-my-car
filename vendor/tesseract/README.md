# vendor/tesseract

On-phone text reading (OCR) for "Read a screenshot". Served from this site, so
a screenshot is read on the phone and nothing is sent to another company. None
of these files load until someone reads a screenshot; then the phone keeps them
for offline use.

| File | From | Version | Licence |
|---|---|---|---|
| `tesseract.esm.min.js` | npm `tesseract.js` `dist/` (source-map line removed) | 7.0.0 | Apache-2.0 (`LICENSE-tesseract.js.md`, `LICENSE-third-party-*.txt`) |
| `worker.min.js` | npm `tesseract.js` `dist/` (source-map line removed) | 7.0.0 | Apache-2.0 |
| `core/tesseract-core-{relaxedsimd-,simd-,}lstm.wasm.js` | npm `tesseract.js-core` | 7.0.0 | Apache-2.0 (`core/LICENSE-tesseract.js-core`) |
| `lang/eng.traineddata.gz` | npm `@tesseract.js-data/eng`, `4.0.0_best_int/` | 1.0.0 | Tesseract's `tessdata_best` model (Apache-2.0); the npm package is MIT |

The phone downloads one of the three core files, whichever its browser can run
fastest, plus `worker.min.js` and the English model: about 7 MB the first time.

SHA-256:

```
bc422741067054cecf2e299a66b32f90b13591f1bdbd42a72d627d165240e8d4  tesseract.esm.min.js
f113187fae220d9f895d7bd28d2b94d7640261ae91031b0d6005c2773fcb9861  worker.min.js
861a536cf9ef8e63cb644d57bab39c388f37f7d6b6f60024b741c5f6b39a59b3  core/tesseract-core-relaxedsimd-lstm.wasm.js
c58b46a4c796c0b8afccf77591d5b875b6896b45d402bbce8caa6f5362447b38  core/tesseract-core-simd-lstm.wasm.js
eef5f8b2f8e20e150680b20adaec4a60babafee3adbe8a94583c81fee46e8680  core/tesseract-core-lstm.wasm.js
45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91  lang/eng.traineddata.gz
```

To update: `npm pack tesseract.js tesseract.js-core @tesseract.js-data/eng`,
copy the same files, and keep the `tesseract.js-core` version the one
`tesseract.js` lists in its `package.json` dependencies.
