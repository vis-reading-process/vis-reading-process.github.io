# chang2025

A viewer for the BubbleView click traces from Chang et al., *Tell Me Without Telling Me: Two-Way Prediction of
Visualization Literacy and Visual Attention* (IEEE VIS 2025, [arXiv:2508.03713](https://arxiv.org/abs/2508.03713)),
with data from [OSF 2crb9](https://osf.io/2crb9).

```sh
npm install
npm run dev              # the built data is already in public/; the two steps below rebuild it
npm run fetch-data       # downloads data.csv, Data.zip and Supplemental.zip (~525 MB) into .osf-cache/; writes public/data/chang2025.json + public/charts
npm run build-elements   # OCR + element detection; writes public/elements/*.png, public/data/elements.json + hits.json
```

`build-elements` needs macOS (Vision OCR through `swift scripts/ocr.swift`), `tesseract`, and Python with numpy, scipy and Pillow.
Run `python3 -I scripts/build_elements.py --debug` to write overlays of the detected elements to `.osf-cache/debug/`.

Views (the URL keeps your place: `#/<chart>/<view>?p=<participantId>&k=<click>`):

- **Replay a trace** (`replay`): step through one participant's clicks on one item.
  - *As seen* shows the blurred chart and the bubble they just revealed. *Clicks on chart* shows the path so far. *Element map* shows the detected elements (hover to inspect).
  - The side panel shows the question, their answer, and what the current click is on: "top of bar · Aug 09 (≈24,929)", "y tick · 25000", "legend · Soda", or "near x tick · Aug 10".
  - The click trace merges repeated clicks on the same element. A lane timeline shows clicks by element type.
  - Keys: ←/→ step, space play, ↑/↓ participant, [ / ] item, 1/2/3 view.
- **All traces** (`browse`): every trace as a strip of colored clicks. Choose all participants on one item, or all items for one participant, then sort and filter.
  Click a square to open the replay at that click.
- **Attention maps** (`aggregate`): group attention maps per chart (radius h/28 discs, as in the authors' `create_mask()`).
  You can compare correct vs wrong answers, or a median split on mini-VLAT, CALVI or SGL scores, with a difference map.

Element detection (`scripts/build_elements.py`) combines three sources: the authors' coarse chart segments (title, legend, axis title, axis), Vision OCR text,
and per-chart fill colors (`CONFIG`). Text becomes title / axis-title / x tick / y tick / legend item / data label. Fills become marks
(bar, segment, bin, slice, tile, region, area, layer, line, point), named by their x tick, legend series and any label on them.
Bars and areas also get a "top / edge" band of ±10 px, so clicks on the top of a bar are recorded as reading its value. Bar values come from a linear fit of the y ticks.
A click on empty space is attributed to the nearest element within half a bubble ("near …"). The detection is heuristic.
A few labels it cannot read are placed by hand (`extra` in `CONFIG`). Check a chart in the Element map before relying on it.

Notes on the data:
- 235 participants and 27 charts (12 mini-VLAT, 15 CALVI), with 164,466 clicks in total.
- **Clicks only.** BubbleView logged no hover or mouse-move data.
- Clicks are in order but have **no per-click timestamps**. Only the trial start time and duration are released.
- `x / multiplier`, `y / multiplier` gives the position in the chart PNG's natural pixels. The fetch script stores it that way.
- The raw Revisit provenance JSON (`participants/*`) that the authors parsed is not on OSF.
