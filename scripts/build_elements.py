"""Detect the elements of each Chang 2025 chart and tag every BubbleView click with the element it landed on.

Inputs (made by fetch_osf.py / ocr.swift):
  public/charts/<id>.png                 stimulus
  .osf-cache/Data.zip                    the authors' ChartSegments/<id>.png  (red=title, green=legend, blue=axis title, black=axis)
  .osf-cache/ocr.jsonl                   macOS Vision OCR words   (swift scripts/ocr.swift public/charts/*.png > .osf-cache/ocr.jsonl)
  public/data/chang2025.json             trials with clicks

Outputs:
  public/elements/<id>.png               element-id raster: id+1 = R + 256*G (0 = nothing), at `scale` x image px
  public/data/elements.json              per chart: elements, plot box, axis calibrations
  public/data/hits.json                  per trial (aligned with chang2025.json trials): [[element at click], [nearest element within half a bubble]]

Element kinds:
  title, axis-title, tick-x, tick-y, legend, legend-item, mark, mark-edge, label, axis, plot

Detection is heuristic (color clustering + OCR + the authors' coarse segments) and tuned per chart in CONFIG.
Run with --debug to write overlay PNGs to .osf-cache/debug/.
"""

import json
import re
import subprocess
import sys
import zipfile
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage as ndi

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / ".osf-cache"
CHARTS = ROOT / "public" / "charts"
OUT_EL = ROOT / "public" / "elements"
OUT_DATA = ROOT / "public" / "data"
DEBUG = "--debug" in sys.argv

# kind: bar | stacked | histogram | pie | treemap | area | stacked-area | line | scatter | bubble | map
# fills: approximate mark fill colors; line: line color; points: point color drawn on a line/area
CONFIG: dict[str, dict] = {
    "areachar-VLAT": dict(kind="area", fills=["#83b4d9"]),
    "barchart-VLAT": dict(kind="bar", fills=["#3a87bf"]),
    "bubblechart-VLAT": dict(kind="bubble", fills=["#6aa6d6"], tol=60),
    "calvi1-CALVI": dict(kind="bar", fills=["#741616"]),
    "calvi10-CALVI": dict(kind="scatter", fills=[], legend_fills=True, tol=70, extra=[("B", 1065, 332, 9)]),
    "calvi11-CALVI": dict(kind="map", extra=[("B", 686, 189, 13)]),
    "calvi12-CALVI": dict(kind="line", line="#000000"),
    "calvi13-CALVI": dict(kind="pie", fills=["#c9481f", "#dcdcdc"], tol=30),
    "calvi14-CALVI": dict(kind="bar", fills=["#4a7a46"]),
    "calvi15-CALVI": dict(kind="bar", fills=["#5a6878"]),
    "calvi2-CALVI": dict(kind="map"),
    "calvi3-CALVI": dict(kind="line", line="#000000", points="#000000"),
    "calvi4-CALVI": dict(kind="map"),
    "calvi5-CALVI": dict(kind="stacked", fills=["#e6d9ea", "#9aadd5", "#2a7b85"]),
    "calvi6-CALVI": dict(kind="bar", fills=["#aaa85c"], extra=[("B", 422, 664, 7), ("C", 617, 664, 7)]),
    "calvi7-CALVI": dict(kind="map", extra=[("A", 187, 209, 7), ("B", 533, 166, 7), ("E", 516, 457, 7)]),
    "calvi8-CALVI": dict(kind="stacked", fills=["#3a9447", "#f5f9b5", "#a8d884"]),
    "calvi9-CALVI": dict(kind="area", fills=["#e58a43"], points="#000000"),
    "choropleth-VLAT": dict(kind="map", split_colors=False),
    "histogram-VLAT": dict(kind="histogram", fills=["#3a87bf"], tol=22),
    "linechart-VLAT": dict(kind="line", line="#1f77b4", points="#1f77b4"),
    "piechart-VLAT": dict(kind="pie", fills=["#a596c7", "#6a9cc8", "#f57a6c", "#fdc88a", "#a6d6a4", "#fdfdc4"], tol=30),
    "scatterplot-VLAT": dict(kind="scatter", fills=["#3a87bf"], tol=70),
    "stackedBar100-VLAT": dict(kind="stacked", fills=["#fcb44a", "#dab565", "#bcbcbc"], tol=28),
    "stackedarea-VLAT": dict(kind="stacked-area", fills=["#3a87bf", "#9cc8e6", "#dce9f5"], tol=28),
    "stackedbar-VLAT": dict(kind="stacked", fills=["#7cc679", "#fcc88a", "#3a6ab5", "#f99a98", "#b9a9d6"], tol=30),
    "treemap-VLAT": dict(kind="treemap", fills=["#9ad69a", "#f9b8a8", "#cbb9db", "#6a8ab9"], tol=40),
}
MAX_DIM = 1400  # working resolution cap (only the 3577 px choropleth is downscaled)
BAR_KINDS = {"bar", "stacked", "histogram"}
MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split()
MONTH_NAMES = "January February March April May June July August September October November December".split()


def hex2rgb(h: str) -> np.ndarray:
    return np.array([int(h[i : i + 2], 16) for i in (1, 3, 5)], float)


def color_dist(img: np.ndarray, c: np.ndarray) -> np.ndarray:
    return np.sqrt(((img - c) ** 2).sum(-1))


def bbox_of(mask: np.ndarray):
    ys, xs = np.nonzero(mask)
    return [int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1]


def parse_num(t: str):
    s = t.replace(",", "").replace("$", "").replace("%", "").replace("−", "-").strip(" -•+.~ł")
    m = re.fullmatch(r"-?\d+(\.\d+)?", s)
    return float(s) if m else None


def clean_text(t: str) -> str:
    t = t.strip()
    t = re.sub(r"^[\-~•·+ł/]+\s*", "", t)
    t = re.sub(r"\s*[\-~•·+ł]+$", "", t)
    if re.fullmatch(r"\d[\d,.]*[%]?[a-zA-Z]", t):  # '10000g' (axis-break glyph read as a letter)
        t = t[:-1]
    return t.strip()


class Chart:
    def __init__(self, cid: str, ocr: dict, seg_png: bytes | None):
        self.id = cid
        self.cfg = CONFIG[cid]
        full = Image.open(CHARTS / f"{cid}.png").convert("RGB")
        self.W0, self.H0 = full.size
        self.s = min(1.0, MAX_DIM / max(full.size))
        if self.s < 1:
            full = full.resize((round(self.W0 * self.s), round(self.H0 * self.s)), Image.LANCZOS)
        self.img = np.asarray(full).astype(float)
        self.H, self.W = self.img.shape[:2]
        self.ocr = ocr
        mn, mx = self.img.min(-1), self.img.max(-1)
        self.white = mn > 232
        self.ink = (mx < 110) & (mx - mn < 40)
        self.elements: list[dict] = []
        self.paint_order: list[tuple[int, np.ndarray]] = []
        self.texts: list[dict] = []
        self.legend_items: list[dict] = []
        self._segments(seg_png)

    # ---- authors' coarse segmentation ------------------------------------
    def _segments(self, seg_png):
        H, W = self.H, self.W
        z = np.zeros((H, W), bool)
        self.seg = {k: z.copy() for k in ("title", "legend", "axis_title", "axis")}
        if seg_png is None:
            self.plot = None
            return
        from io import BytesIO

        sm = Image.open(BytesIO(seg_png)).convert("RGB").resize((W, H), Image.NEAREST)
        a = np.asarray(sm).astype(int)
        r, g, b = a[..., 0], a[..., 1], a[..., 2]
        self.seg["title"] = (r > 200) & (g < 60) & (b < 60)
        self.seg["legend"] = (g > 200) & (r < 60) & (b < 60)
        self.seg["axis_title"] = (b > 200) & (r < 60) & (g < 60)
        black = (r < 60) & (g < 60) & (b < 60)
        self.seg["axis"] = black
        self.plot = None
        self.xstrip = z.copy()
        self.ystrip = z.copy()
        if black.sum() > 100:
            x0, y0, x1, y1 = bbox_of(black)
            rows = black.sum(1)
            horiz = rows > 0.6 * (x1 - x0)
            self.xstrip = black & horiz[:, None]
            self.ystrip = black & ~self.xstrip
            if self.ystrip.any() and self.xstrip.any():
                _, _, yx1, _ = bbox_of(self.ystrip)
                _, xy0, _, _ = bbox_of(self.xstrip)
                self.plot = [yx1, y0, x1, xy0]
            elif self.xstrip.any():
                _, xy0, _, _ = bbox_of(self.xstrip)
                self.plot = [x0, y0, x1, xy0]

    # ---- elements -----------------------------------------------------------
    def add(self, kind: str, typ: str, label: str, mask: np.ndarray | None, box=None, **extra) -> int:
        eid = len(self.elements)
        if mask is not None and box is None:
            box = bbox_of(mask)
        el = {"id": eid, "kind": kind, "type": typ, "label": label, "bbox": [round(v / self.s, 1) for v in box], **extra}
        self.elements.append(el)
        if mask is not None:
            self.paint_order.append((eid, mask))
        return eid

    def rect_mask(self, box, pad=0):
        m = np.zeros((self.H, self.W), bool)
        x0, y0, x1, y1 = (int(round(v)) for v in box)
        m[max(0, y0 - pad) : min(self.H, y1 + pad), max(0, x0 - pad) : min(self.W, x1 + pad)] = True
        return m

    # ---- text ----------------------------------------------------------------
    def build_texts(self):
        s = self.s
        by_obs: dict[int, list] = {}
        for w in self.ocr["words"]:
            by_obs.setdefault(w["obs"], []).append(w)
        groups = []
        for ws in by_obs.values():
            ws.sort(key=lambda w: w["box"][0])
            cur = [ws[0]]
            for w in ws[1:]:
                p = cur[-1]
                h = min(p["box"][3], w["box"][3])
                gap = w["box"][0] - (p["box"][0] + p["box"][2])
                vov = min(p["box"][1] + p["box"][3], w["box"][1] + w["box"][3]) - max(p["box"][1], w["box"][1])
                both_num = parse_num(p["text"]) is not None and parse_num(w["text"]) is not None
                is_month = w["text"][:3].lower() in MONTHS and p["text"][:3].lower() in MONTHS
                if (gap > 0.45 * h and vov > 0.5 * h) or both_num or is_month:
                    groups.append(cur)
                    cur = [w]
                else:
                    cur.append(w)
            groups.append(cur)
        for g in groups:
            x0 = min(w["box"][0] for w in g) * s
            y0 = min(w["box"][1] for w in g) * s
            x1 = max(w["box"][0] + w["box"][2] for w in g) * s
            y1 = max(w["box"][1] + w["box"][3] for w in g) * s
            text = clean_text(" ".join(w["text"] for w in g))
            if not text or not re.search(r"[A-Za-z0-9]", text):
                continue
            words = [{"text": clean_text(w["text"]), "box": [w["box"][0] * s, w["box"][1] * s, (w["box"][0] + w["box"][2]) * s, (w["box"][1] + w["box"][3]) * s]} for w in g]
            self.texts.append({"text": text, "box": [x0, y0, x1, y1], "words": words})
        if self.texts:
            mh = float(np.median([min(t["box"][3] - t["box"][1], t["box"][2] - t["box"][0]) for t in self.texts]))
            # OCR sometimes returns a huge box for a stray glyph inside the plot
            self.texts = [t for t in self.texts if min(t["box"][3] - t["box"][1], t["box"][2] - t["box"][0]) < 3 * mh or len(t["text"]) > 6]
        # labels detection cannot read, placed by hand: (text, center x, center y, half size) in image px
        for text, cx, cy, r in self.cfg.get("extra", []):
            self.texts.append({"text": text, "box": [(cx - r) * s, (cy - r) * s, (cx + r) * s, (cy + r) * s], "boxed": True})
        self.texts += self.boxed_letters()
        if self.cfg.get("letter_ticks"):
            self.texts += self.letter_ticks()

    def split_tick_rows(self):
        """A horizontal row of x tick labels often comes back as one OCR line ('Zurich Stockholm Paris'). Split it."""
        out = []
        for t in self.texts:
            ws = t.get("words") or []
            horiz = (t["box"][3] - t["box"][1]) < 1.6 * max(w["box"][3] - w["box"][1] for w in ws) if ws else False
            if t["role"] == "tick-x" and horiz and len(ws) >= 3:
                pieces = ws
            else:
                pieces = [t]
            for p in pieces:
                # camel-joined words: 'SeptemberOctober' -> 'September', 'October'
                parts = re.findall(r"[A-Z][a-z]+|[^A-Z]+", p["text"]) if t["role"] == "tick-x" and re.fullmatch(r"([A-Z][a-z]+){2,}", p["text"]) else [p["text"]]
                x0, y0, x1, y1 = p["box"]
                n = sum(len(q) for q in parts)
                acc = 0
                for q in parts:
                    a, b = x0 + (x1 - x0) * acc / n, x0 + (x1 - x0) * (acc + len(q)) / n
                    acc += len(q)
                    full = [m for m in MONTH_NAMES if len(q) >= 4 and m.startswith(q)]
                    out.append({**{k: v for k, v in t.items() if k not in ("words",)}, "text": full[0] if full else q, "box": [a, y0, b, y1]})
        self.texts = out

    def letter_ticks(self):
        """Single-letter x tick labels OCR misses (calvi6: A B C)."""
        if self.plot is None:
            return []
        px0, py0, px1, py1 = self.plot
        zone = self.rect_mask([px0, py1 + 2, px1, py1 + 40 * self.s])
        lab, n = ndi.label(self.ink & zone, structure=np.ones((3, 3)))
        out = []
        known = [t["box"] for t in self.texts]
        for sl in ndi.find_objects(lab):
            h, w = sl[0].stop - sl[0].start, sl[1].stop - sl[1].start
            if h < 7 or w < 5 or h > 30:
                continue
            box = [sl[1].start - 2, sl[0].start - 2, sl[1].stop + 2, sl[0].stop + 2]
            cx, cy = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
            if any(k[0] - 3 <= cx <= k[2] + 3 and k[1] - 3 <= cy <= k[3] + 3 for k in known):
                continue
            letter = self.read_letter(box)
            if letter:
                out.append({"text": letter, "box": box})
        return out

    def boxed_letters(self):
        """Single letters in small outlined white boxes (CALVI region labels) that OCR misses."""
        if self.cfg["kind"] not in ("map", "stacked"):
            return []
        lab, n = ndi.label(self.img.min(-1) > 200)
        found = []
        known = [t["box"] for t in self.texts]
        for i, sl in enumerate(ndi.find_objects(lab), 1):
            if sl is None:
                continue
            h = sl[0].stop - sl[0].start
            w = sl[1].stop - sl[1].start
            if not (7 <= h <= 40 * self.s and 7 <= w <= 40 * self.s and 0.5 < w / h < 2):
                continue
            comp = lab[sl] == i
            filled = ndi.binary_fill_holes(comp)
            # an outlined box: the white area has a dark glyph inside and a dark border around it
            if filled.sum() < 0.9 * h * w or (filled & ~comp).sum() < 18:
                continue
            box = [sl[1].start, sl[0].start, sl[1].stop, sl[0].stop]
            cx, cy = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
            if any(k[0] <= cx <= k[2] and k[1] <= cy <= k[3] for k in known):
                continue
            letter = self.read_letter(box)
            if letter:
                found.append({"text": letter, "box": [box[0] - 2, box[1] - 2, box[2] + 2, box[3] + 2], "boxed": True})
        return found

    def read_letter(self, box, alphabet="ABCDE"):
        x0, y0, x1, y1 = (int(v) for v in box)
        crop = Image.fromarray(self.img[y0:y1, x0:x1].astype(np.uint8)).convert("L")
        crop = crop.resize((crop.width * 6, crop.height * 6), Image.LANCZOS)
        canvas = Image.new("L", (crop.width + 80, crop.height + 80), 255)
        canvas.paste(crop, (40, 40))
        tmp = CACHE / "letter.png"
        canvas.save(tmp)
        out = subprocess.run(
            ["tesseract", str(tmp), "-", "--psm", "10", "-c", f"tessedit_char_whitelist={alphabet}"],
            capture_output=True, text=True,
        ).stdout.strip()
        return out[:1] if out else None

    def role_of(self, box):
        m = self.rect_mask(box)
        votes = {k: (self.seg[k] & m).sum() for k in ("title", "legend", "axis_title")}
        k, v = max(votes.items(), key=lambda kv: kv[1])
        area = m.sum()
        if v > 0.3 * area:
            return k
        cx, cy = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
        if self.plot:
            px0, py0, px1, py1 = self.plot
            on_axis = (self.seg["axis"] & m).sum() > 0.3 * area
            if (self.xstrip & m).sum() > 0.3 * area or (cy > py1 and px0 - 20 <= cx <= px1 + 20 and on_axis):
                return "tick-x"
            if (self.ystrip & m).sum() > 0.3 * area or (cx < px0 and on_axis):
                return "tick-y"
            if cy > py1 and px0 <= cx <= px1:
                return "tick-x"
            if cx < px0 and py0 - 10 <= cy <= py1 + 10:
                return "tick-y"
        return "label"

    # ---- marks -----------------------------------------------------------------
    def exclusion(self):
        ex = self.seg["title"] | self.seg["axis_title"] | ndi.binary_dilation(self.seg["legend"], iterations=4)
        for t in self.texts:
            if t["role"] not in ("label",):
                ex |= self.rect_mask(t["box"], 2)
        return ex

    def fill_masks(self):
        cfg = self.cfg
        fills = [hex2rgb(h) for h in cfg.get("fills", [])]
        if cfg.get("legend_fills"):
            fills = [np.array(li["color"]) for li in self.legend_items if li.get("color") is not None]
        tol = cfg.get("tol", 35)
        if not fills:
            return []
        d = np.stack([color_dist(self.img, c) for c in fills])
        nearest = d.argmin(0)
        ok = d.min(0) < tol
        return [(i, ok & (nearest == i)) for i in range(len(fills))]

    def split_by_top(self, m):
        """Cut fused bars apart where the top profile jumps (adjacent histogram bins)."""
        m = m.copy()
        lab, n = ndi.label(m)
        for sl in ndi.find_objects(lab):
            sub = m[sl]
            cols = sub.any(0)
            tops = np.where(cols, sub.argmax(0), -1)
            for x in range(1, len(tops)):
                if tops[x] >= 0 and tops[x - 1] >= 0 and abs(int(tops[x]) - int(tops[x - 1])) > 3:
                    sub[:, x] = False
            m[sl] = sub
        return m

    def build_marks(self):
        kind = self.cfg["kind"]
        ex = self.exclusion()
        marks = []
        if kind == "map":
            m = ~self.white & ~self.ink & ~ex
            gray = (self.img.max(-1) - self.img.min(-1) < 12) & (self.img.min(-1) > 150)
            m &= ~gray
            m = ndi.binary_opening(m, iterations=1)
            # same-colored neighbors touch across 1 px borders: label each color class separately on an eroded mask
            q = (self.img // 24).astype(int)
            key = q[..., 0] * 10000 + q[..., 1] * 100 + q[..., 2]
            lab = np.zeros(m.shape, int)
            nxt = 0
            core = ndi.binary_erosion(m, iterations=1)
            if not self.cfg.get("split_colors", True):
                key = np.zeros_like(key)
            vals, counts = np.unique(key[core], return_counts=True)
            for v, c in zip(vals, counts):
                if c < 30 * self.s * self.s:
                    continue
                l, k = ndi.label(core & (key == v))
                lab[l > 0] = l[l > 0] + nxt
                nxt += k
            # grow labels back over the whole mask
            _, (iy, ix) = ndi.distance_transform_edt(lab == 0, return_indices=True)
            grown = lab[iy, ix] * m
            sizes = np.bincount(grown.ravel())
            for i in range(1, len(sizes)):
                if sizes[i] < 40 * self.s * self.s:
                    continue
                marks.append(("region", grown == i, None))
        elif kind == "line":
            if self.plot:
                line = color_dist(self.img, hex2rgb(self.cfg["line"])) < 90
                pm = self.rect_mask([self.plot[0] + 4, self.plot[1], self.plot[2], self.plot[3] - 4])
                line &= pm & ~ex
                lab, n = ndi.label(line, structure=np.ones((3, 3)))
                sizes = ndi.sum(line, lab, range(1, n + 1))
                keep = np.isin(lab, [i + 1 for i, sz in enumerate(sizes) if sz > 60])
                if keep.any():
                    marks.append(("line", ndi.binary_dilation(keep, iterations=int(6 * max(self.s, 0.5))), None))
                    self.line_pixels = keep
        else:
            typ = {"bar": "bar", "stacked": "segment", "histogram": "bin", "pie": "slice", "treemap": "tile",
                   "area": "area", "stacked-area": "layer", "scatter": "point", "bubble": "bubble"}[kind]
            for fi, m in self.fill_masks():
                m &= ~ex
                if kind in ("area", "stacked-area") or (kind == "scatter" and self.cfg.get("legend_fills")):
                    # one element per series: gridlines and overlaps would otherwise shatter it
                    if kind == "scatter":
                        m = ndi.binary_dilation(m, iterations=2)
                    else:
                        m = ndi.binary_closing(ndi.binary_opening(m, iterations=2), iterations=3) & ~ex
                    if m.sum() > 50:
                        marks.append(("points" if kind == "scatter" else typ, m, fi))
                    continue
                if kind not in ("scatter", "bubble"):
                    m = ndi.binary_opening(m, iterations=1)
                if kind in BAR_KINDS:
                    m = self.split_by_top(m)
                lab, n = ndi.label(m)
                if n == 0:
                    continue
                sizes = ndi.sum(m, lab, range(1, n + 1))
                min_area = {"scatter": 3, "bubble": 8}.get(kind, 80)
                for i, sz in enumerate(sizes, 1):
                    if sz < min_area:
                        continue
                    comp = lab == i
                    if kind in ("scatter", "bubble"):
                        comp = ndi.binary_dilation(comp, iterations=2)
                    marks.append((typ, comp, fi))
        pts = self.cfg.get("points")
        if pts and self.plot:
            pm = color_dist(self.img, hex2rgb(pts)) < 90
            pm &= self.rect_mask(self.plot) & ~ex
            core = ndi.binary_erosion(pm, iterations=2)
            lab, n = ndi.label(core)
            for i in range(1, n + 1):
                comp = ndi.binary_dilation(lab == i, iterations=5)
                marks.append(("point", comp, None))
        return marks

    # ---- naming ------------------------------------------------------------------
    def legend_swatches(self):
        leg = ndi.binary_dilation(self.seg["legend"], iterations=6)
        for t in self.texts:
            if t["role"] != "legend":
                continue
            x0, y0, x1, y1 = t["box"]
            h = y1 - y0
            sw = self.rect_mask([x0 - 2.2 * h - 4, y0 - 0.1 * h, x0 + 1.2 * h, y1 + 0.1 * h]) & leg
            px = self.img[sw & (self.img.min(-1) < 248) & ~self.ink]
            color = None
            if len(px) >= 4:
                q = (px // 12).astype(int)
                keys, inv, counts = np.unique(q, axis=0, return_inverse=True, return_counts=True)
                color = px[inv.ravel() == counts.argmax()].mean(0).tolist()
            self.legend_items.append({"text": t["text"], "box": [x0 - 2.2 * h - 4, y0, x1, y1], "color": color})

    def calib(self, role):
        pts = []
        for t in self.texts:
            if t["role"] != role:
                continue
            v = parse_num(t["text"])
            if v is None:
                continue
            c = (t["box"][1] + t["box"][3]) / 2 if role == "tick-y" else (t["box"][0] + t["box"][2]) / 2
            pts.append((c / self.s, v))
        if len(pts) < 3:
            return None
        p = np.array(pts)
        a, b = np.polyfit(p[:, 0], p[:, 1], 1)
        resid = np.abs(p[:, 0] * a + b - p[:, 1])
        span = p[:, 1].max() - p[:, 1].min()
        if span == 0:
            return None
        # drop one misread tick if it is the only outlier
        if resid.max() > 0.04 * span and len(pts) >= 4:
            keep = resid < resid.max()
            a, b = np.polyfit(p[keep, 0], p[keep, 1], 1)
            resid = np.abs(p[keep, 0] * a + b - p[keep, 1])
        if resid.max() > 0.04 * span:
            return None
        return {"a": float(a), "b": float(b)}

    def fmt(self, v):
        av = abs(v)
        return f"{v:,.0f}" if av >= 100 else f"{v:,.1f}" if av >= 10 else f"{v:,.2f}"

    def run(self):
        self.build_texts()
        for t in self.texts:
            t["role"] = self.role_of(t["box"])
        self.split_tick_rows()
        self.legend_swatches()
        self.ycal = self.calib("tick-y")
        self.xcal = self.calib("tick-x")
        ticks_x = [t for t in self.texts if t["role"] == "tick-x"]

        # background zones
        if self.plot:
            self.add("plot", "plot area", "plot area (empty)", self.rect_mask(self.plot))
        if self.xstrip.any():
            self.add("axis", "x axis", "x axis", self.xstrip)
        if self.ystrip.any():
            self.add("axis", "y axis", "y axis", self.ystrip)

        # marks
        kind = self.cfg["kind"]
        marks = self.build_marks()
        mark_ids = []
        mark_masks = []
        series_names = [li["text"] for li in self.legend_items]
        # bars -> x ticks by rank when the counts agree (rotated labels make nearest-x unreliable)
        rank_cat = {}
        bar_like = [i for i, (typ, _, _) in enumerate(marks) if typ in ("bar", "segment")]
        if bar_like and ticks_x:
            centers = sorted(((bbox_of(marks[i][1])[0] + bbox_of(marks[i][1])[2]) / 2, i) for i in bar_like)
            cols = []
            for cx, i in centers:
                if cols and cx - cols[-1][0] < 12 * self.s:
                    cols[-1][1].append(i)
                else:
                    cols.append([cx, [i]])
            def anchor(t):
                x0, y0, x1, y1 = t["box"]
                rotated = (y1 - y0) > 2.2 * min(w["box"][3] - w["box"][1] for w in t["words"]) if t.get("words") else False
                return x0 + 0.12 * (x1 - x0) if rotated else (x0 + x1) / 2
            tk = sorted(ticks_x, key=anchor)
            if len(cols) == len(tk):
                for (cx, idx), t in zip(cols, tk):
                    for i in idx:
                        rank_cat[i] = t["text"]
        for mi, (typ, mask, fi) in enumerate(marks):
            box = bbox_of(mask)
            px = self.img[mask & ~self.ink & ~self.white]
            color = np.median(px, 0) if len(px) else None
            series = None
            if color is not None and self.legend_items and kind != "line":
                cands = [(np.linalg.norm(np.array(li["color"]) - color), li["text"]) for li in self.legend_items if li["color"] is not None]
                if cands:
                    dmin, name = min(cands)
                    if dmin < 90:
                        series = name
            cat = None
            cx = (box[0] + box[2]) / 2
            if ticks_x and typ in ("bar", "segment", "point", "bin"):
                near = min(ticks_x, key=lambda t: abs((t["box"][0] + t["box"][2]) / 2 - cx))
                ncx = (near["box"][0] + near["box"][2]) / 2
                if mi in rank_cat:
                    cat = rank_cat[mi]
                elif typ == "bin" and self.xcal:
                    lo_v = self.xcal["a"] * box[0] / self.s + self.xcal["b"]
                    hi_v = self.xcal["a"] * box[2] / self.s + self.xcal["b"]
                    width = max(1, round(hi_v - lo_v))
                    lo_v = round(lo_v / width) * width
                    cat = f"{lo_v:g}–{lo_v + width:g}"
                elif typ == "bin":
                    # histogram ticks sit on bin edges
                    edges = sorted(((t["box"][0] + t["box"][2]) / 2, t["text"]) for t in ticks_x)
                    lo = [e for e in edges if e[0] <= cx]
                    hi = [e for e in edges if e[0] >= cx]
                    lo_t = lo[-1][1] if lo else "0"
                    hi_t = hi[0][1] if hi else "…"
                    cat = f"{lo_t}–{hi_t}" if lo else f"<{hi_t}"
                elif abs(ncx - cx) < max(40 * self.s, (box[2] - box[0])):
                    cat = near["text"]
            parts = [p for p in (cat, series) if p]
            extra = {}
            if color is not None:
                extra["color"] = "#%02x%02x%02x" % tuple(int(c) for c in color)
            if typ in ("bar", "segment", "bin") and self.ycal:
                top = box[1] / self.s
                extra["value"] = self.ycal["a"] * top + self.ycal["b"]
            label = typ + (" · " + " · ".join(parts) if parts else "")
            eid = self.add("mark", typ, label, mask, box, series=series, category=cat, **extra)
            mark_ids.append(eid)
            mark_masks.append(mask)

        # name marks from data labels that sit on them (pie, treemap, maps, lettered segments)
        label_texts = [t for t in self.texts if t["role"] == "label"]
        if mark_masks:
            stack = np.zeros((self.H, self.W), int) - 1
            for i, m in enumerate(mark_masks):
                stack[m] = i
            for t in label_texts:
                x0, y0, x1, y1 = (int(round(v)) for v in t["box"])
                ring = self.rect_mask([x0, y0, x1, y1], 6)
                inner = stack[ring]
                inner = inner[inner >= 0]
                if len(inner):
                    mi = np.bincount(inner).argmax()
                    t["parent"] = mark_ids[mi]
                    el = self.elements[mark_ids[mi]]
                    el.setdefault("names", []).append(t["text"])
            for mid in mark_ids:
                el = self.elements[mid]
                if el.get("names") and el["type"] in ("slice", "tile", "region", "segment", "bubble", "point", "layer", "area"):
                    el["label"] = el["type"] + " · " + " / ".join(el["names"]) + (f" · {el['series']}" if el.get("series") and el["type"] != "segment" else "")
                    if el["type"] == "segment" and el.get("category"):
                        el["label"] = f"segment · {el['category']} · {' / '.join(el['names'])}"

        # edges: top of bars / segments, upper boundary of areas
        band = max(3, round(10 * self.s))
        if kind in BAR_KINDS:
            for mid, m in zip(mark_ids, mark_masks):
                el = self.elements[mid]
                x0, y0, x1, y1 = bbox_of(m)
                if y1 - y0 < 6:
                    continue
                bm = self.rect_mask([x0, y0 - band, x1, y0 + band])
                val = f" (≈{self.fmt(el['value'])})" if "value" in el else ""
                what = el["label"].split(" · ", 1)[1] if " · " in el["label"] else ""
                self.add("mark-edge", f"{el['type']} top", f"top of {el['type']}" + (f" · {what}" if what else "") + val, bm, parent=mid)
        elif kind in ("area", "stacked-area"):
            for mid, m in zip(mark_ids, mark_masks):
                el = self.elements[mid]
                cols = m.any(0)
                tops = np.where(cols, m.argmax(0), -1)
                em = np.zeros_like(m)
                for x in np.nonzero(cols)[0]:
                    em[max(0, tops[x] - band) : tops[x] + band, x] = True
                what = el["label"].split(" · ", 1)[1] if " · " in el["label"] else ""
                self.add("mark-edge", "area edge", "upper edge of area" + (f" · {what}" if what else ""), em, parent=mid)

        # legend
        if self.seg["legend"].any():
            lid = self.add("legend", "legend", "legend", self.seg["legend"])
            for li in self.legend_items:
                self.add("legend-item", "legend item", f"legend · {li['text']}", self.rect_mask(li["box"], 2), parent=lid,
                         color=None if li["color"] is None else "#%02x%02x%02x" % tuple(int(c) for c in li["color"]))
        # title / axis titles (authors' regions, named by the OCR text inside)
        for key, kname in (("title", "title"), ("axis_title", "axis-title")):
            lab, n = ndi.label(self.seg[key])
            for i in range(1, n + 1):
                m = lab == i
                inside = [t["text"] for t in self.texts if t["role"] == key and m[int((t["box"][1] + t["box"][3]) / 2), int((t["box"][0] + t["box"][2]) / 2)]]
                inside = sorted(inside, key=len, reverse=True)
                self.add(kname, kname.replace("-", " "), f"{kname.replace('-', ' ')} · {' '.join(inside)}" if inside else kname.replace("-", " "), m)
        # text not covered by the authors' regions
        for t in self.texts:
            r = t["role"]
            if r in ("title", "axis_title", "legend"):
                continue
            kindname = {"tick-x": "tick-x", "tick-y": "tick-y"}.get(r, "label")
            pre = {"tick-x": "x tick", "tick-y": "y tick"}.get(r, "label")
            extra = {"parent": t["parent"]} if "parent" in t else {}
            if t.get("boxed"):
                extra["boxed"] = True
            self.add(kindname, pre, f"{pre} · {t['text']}", self.rect_mask(t["box"], 3), text=t["text"], **extra)

        # raster
        ids = np.zeros((self.H, self.W), np.int32)
        for eid, m in self.paint_order:
            ids[m] = eid + 1
        self.ids = ids

    def save(self):
        OUT_EL.mkdir(parents=True, exist_ok=True)
        rgb = np.zeros((self.H, self.W, 3), np.uint8)
        rgb[..., 0] = self.ids % 256
        rgb[..., 1] = self.ids // 256
        rgb[..., 2] = np.where(self.ids > 0, 255, 0)
        Image.fromarray(rgb).save(OUT_EL / f"{self.id}.png", optimize=True)
        return {
            "w": self.W0, "h": self.H0, "scale": self.s, "kind": self.cfg["kind"],
            "plot": None if not self.plot else [round(v / self.s, 1) for v in self.plot],
            "ycal": self.ycal, "xcal": self.xcal,
            "elements": self.elements,
        }

    def hit(self, x, y, r):
        """(element at the click, nearest informative element within r) in element ids, -1 if none."""
        X, Y = int(x * self.s), int(y * self.s)
        if not (0 <= X < self.W and 0 <= Y < self.H):
            return -1, -1
        e = int(self.ids[Y, X]) - 1
        weak = e < 0 or self.elements[e]["kind"] in ("plot", "axis", "legend")
        n = -1
        if weak:
            R = int(r * self.s)
            y0, y1, x0, x1 = max(0, Y - R), min(self.H, Y + R + 1), max(0, X - R), min(self.W, X + R + 1)
            win = self.ids[y0:y1, x0:x1] - 1
            yy, xx = np.mgrid[y0:y1, x0:x1]
            d = (yy - Y) ** 2 + (xx - X) ** 2
            ok = (win >= 0) & (d <= R * R)
            if ok.any():
                kinds = np.array([self.elements[i]["kind"] not in ("plot", "axis", "legend") if i >= 0 else False for i in range(-1, len(self.elements))])
                ok &= kinds[win + 1]
                if ok.any():
                    j = np.argmin(np.where(ok, d, 1 << 30))
                    n = int(win.flat[j])
        return e, n

    def debug(self):
        out = CACHE / "debug"
        out.mkdir(exist_ok=True)
        pal = {"plot": (240, 240, 240), "axis": (160, 160, 160), "mark": (60, 140, 220), "mark-edge": (230, 60, 60), "legend": (120, 220, 120),
               "legend-item": (20, 160, 60), "title": (240, 160, 0), "axis-title": (170, 90, 220), "tick-x": (0, 190, 190), "tick-y": (0, 140, 140), "label": (240, 0, 160)}
        col = np.zeros((len(self.elements) + 1, 3))
        rng = np.random.default_rng(0)
        for el in self.elements:
            c = np.array(pal[el["kind"]], float)
            if el["kind"] == "mark":
                c = c * 0.6 + rng.integers(0, 255, 3) * 0.4
            col[el["id"] + 1] = c
        over = col[self.ids]
        a = (self.ids > 0)[..., None] * 0.55
        mix = self.img * (1 - a) + over * a
        Image.fromarray(mix.astype(np.uint8)).save(out / f"{self.id}.png")


def main():
    data = json.loads((OUT_DATA / "chang2025.json").read_text())
    ocr = {}
    for line in (CACHE / "ocr.jsonl").read_text().splitlines():
        d = json.loads(line)
        ocr[Path(d["file"]).stem] = d
    segs = {}
    with zipfile.ZipFile(CACHE / "Data.zip") as z:
        for n in z.namelist():
            if n.startswith("Data/ChartSegments/") and n.endswith(".png"):
                segs[Path(n).stem] = z.read(n)

    only = [a for a in sys.argv[1:] if not a.startswith("--")]
    out = {}
    charts = {}
    for c in data["charts"]:
        if only and c["id"] not in only:
            continue
        ch = Chart(c["id"], ocr[c["id"]], segs.get(c["id"]))
        ch.run()
        out[c["id"]] = ch.save()
        charts[c["id"]] = ch
        if DEBUG:
            ch.debug()
        kinds = {}
        for el in ch.elements:
            kinds[el["kind"]] = kinds.get(el["kind"], 0) + 1
        print(f"{c['id']:20s} {ch.cfg['kind']:12s} ycal={'y' if ch.ycal else '-'} xcal={'y' if ch.xcal else '-'} {kinds}")
    if only:
        return

    (OUT_DATA / "elements.json").write_text(json.dumps(out, separators=(",", ":")))
    hits = []
    for t in data["trials"]:
        ch = charts[data["charts"][t["c"]]["id"]]
        r = 32 / (t["mult"] or 1)
        es, ns = [], []
        for i in range(0, len(t["xy"]), 2):
            e, n = ch.hit(t["xy"][i], t["xy"][i + 1], r / 2)
            es.append(e)
            ns.append(n)
        hits.append([es, ns])
    (OUT_DATA / "hits.json").write_text(json.dumps(hits, separators=(",", ":")))
    print("wrote elements.json, hits.json, elements/*.png")


if __name__ == "__main__":
    main()
