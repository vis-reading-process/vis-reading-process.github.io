"""Fetch Chang et al. 2025 ("Tell Me Without Telling Me", arXiv:2508.03713) data from OSF
(https://osf.io/2crb9) and build the compact files the viewer loads.

Downloads (cached in ../.osf-cache, skipped if present):
  data.csv          https://osf.io/download/w4mqz/   one row per participant x trial, BubbleView click_records
  Data.zip          https://osf.io/download/e2juc/   stimulus PNGs (Data/original_charts/*.png)
  Supplemental.zip  https://osf.io/download/qa9j3/   Sal2Lit/task.json (question text + answer options)

Writes:
  ../public/data/chang2025.json   (charts, trials, and per-participant scores, demographics and SGL item answers)
  ../public/charts/<trialId>.png

What the data contains: BubbleView clicks only. The study logged no hover or mouse-move data,
and clicks carry no per-click timestamp (only trial start/end). Click x,y are screen px on the
displayed chart; dividing by `multiplier` gives px in the chart PNG's natural size (this is what
the authors' create_mask() does).

Run from anywhere:  python3 -I chang2025/scripts/fetch_osf.py
"""

import ast
import csv
import json
import struct
import sys
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / ".osf-cache"
OUT_DATA = ROOT / "public" / "data"
OUT_CHARTS = ROOT / "public" / "charts"

FILES = {
    "data.csv": "https://osf.io/download/w4mqz/",
    "Data.zip": "https://osf.io/download/e2juc/",
    "Supplemental.zip": "https://osf.io/download/qa9j3/",
}


def fetch(name: str, url: str) -> Path:
    dest = CACHE / name
    if dest.exists() and dest.stat().st_size > 0:
        print(f"cached  {name}")
        return dest
    print(f"fetch   {name} <- {url}")
    tmp = dest.with_suffix(dest.suffix + ".part")
    req = urllib.request.Request(url, headers={"User-Agent": "chang2025-viewer"})
    with urllib.request.urlopen(req) as r, open(tmp, "wb") as f:
        while chunk := r.read(1 << 20):
            f.write(chunk)
    tmp.rename(dest)
    return dest


def num(s: str):
    try:
        v = float(s)
    except (TypeError, ValueError):
        return None
    return None if v != v else v  # NaN -> None


def main() -> None:
    CACHE.mkdir(exist_ok=True)
    OUT_DATA.mkdir(parents=True, exist_ok=True)
    OUT_CHARTS.mkdir(parents=True, exist_ok=True)
    paths = {k: fetch(k, u) for k, u in FILES.items()}

    # --- question text + options
    with zipfile.ZipFile(paths["Supplemental.zip"]) as z:
        tasks = json.loads(z.read("Literacy-Saliency/Sal2Lit/task.json"))

    # --- stimulus images
    sizes: dict[str, tuple[int, int]] = {}
    with zipfile.ZipFile(paths["Data.zip"]) as z:
        for n in z.namelist():
            if not n.startswith("Data/original_charts/") or not n.endswith(".png"):
                continue
            b = z.read(n)
            if b[:8] != b"\x89PNG\r\n\x1a\n":
                print(f"skip non-PNG {n}", file=sys.stderr)
                continue
            name = Path(n).name
            if "/" in name or name.startswith("."):
                continue
            sizes[name[:-4]] = struct.unpack(">II", b[16:24])
            (OUT_CHARTS / name).write_bytes(b)

    # --- trials
    csv.field_size_limit(1 << 30)
    all_rows = list(csv.DictReader(open(paths["data.csv"], newline="")))
    rows = [r for r in all_rows if r["trialId"].endswith(("-VLAT", "-CALVI"))]

    chart_ids = sorted(
        {r["trialId"] for r in rows},
        key=lambda t: (t.endswith("-CALVI"), int(t[5:-6]) if t.startswith("calvi") else 0, t),
    )
    charts = []
    for cid in chart_ids:
        first = next(r for r in rows if r["trialId"] == cid)
        task = tasks.get(cid.rsplit("-", 1)[0], {})
        w, h = sizes[cid]
        charts.append(
            {
                "id": cid,
                "test": cid.rsplit("-", 1)[1],
                "question": first["instruction"].strip().strip("*").strip(),
                "options": task.get("options", []),
                "correct": first["correctAnswer"],
                "w": w,
                "h": h,
            }
        )
    cidx = {c["id"]: i for i, c in enumerate(charts)}

    pids = sorted({r["participantId"] for r in rows})
    pidx = {p: i for i, p in enumerate(pids)}
    pinfo: dict[str, dict] = {}

    # --- participant-level responses: demographics (4 items) and the SGL self-assessment (10 items, 1-6)
    extra: dict[str, dict] = {}
    for r in all_rows:
        tid, p = r["trialId"], r["participantId"]
        if tid == "demographics":
            extra.setdefault(p, {}).setdefault("demo", {})[r["responseId"]] = r["answer"]
        elif tid == "self_assessment" and r["responseId"].startswith("SGL-item-"):
            i = int(r["responseId"].rsplit("-", 1)[1]) - 1
            v = r["answer"].split(" ", 1)[0]
            sgl = extra.setdefault(p, {}).setdefault("sglItems", [None] * 10)
            sgl[i] = int(v) if v.isdigit() else None
    sgl_prompts: dict[int, str] = {}
    for r in all_rows:
        if r["trialId"] == "self_assessment" and r["responseId"].startswith("SGL-item-"):
            sgl_prompts[int(r["responseId"].rsplit("-", 1)[1])] = r["responsePrompt"].split(": ", 1)[-1]

    trials = []
    n_clicks = 0
    for r in rows:
        p = r["participantId"]
        pinfo.setdefault(
            p,
            {
                "id": p,
                "vlat": num(r["vlat_score"]),
                "calvi": num(r["calvi_score"]),
                "sgl": num(r["SGL_score"]),
                "demo": extra.get(p, {}).get("demo"),
                "sglItems": extra.get(p, {}).get("sglItems"),
            },
        )
        xy: list[float] = []
        mult = None
        if r["click_records"].startswith("["):
            for c in ast.literal_eval(r["click_records"]):
                mult = c["multiplier"]
                xy += [round(c["x"] / mult, 1), round(c["y"] / mult, 1)]
        n_clicks += len(xy) // 2
        ans = r["answer"]
        status = "skip" if ans == "Skip" else "timeout" if ans == "Timeout" else "answered"
        trials.append(
            {
                "c": cidx[r["trialId"]],
                "p": pidx[p],
                "order": int(num(r["trialOrder"]) or -1),
                "answer": ans,
                "ok": status == "answered" and ans == r["correctAnswer"],
                "status": status,
                "dur": num(r["duration"]),
                "start": r["startTime"] if r["startTime"] not in ("", "undefined") else None,
                "mult": mult,
                "xy": xy,
            }
        )

    out = {
        "source": {
            "paper": "Chang, Wang, Wang, Zhou, Bulling, Bearfield. Tell Me Without Telling Me: Two-Way Prediction of Visualization Literacy and Visual Attention. IEEE VIS 2025.",
            "arxiv": "https://arxiv.org/abs/2508.03713",
            "osf": "https://osf.io/2crb9",
            "files": FILES,
            "notes": "BubbleView clicks only (no hover/mousemove logged). Clicks are ordered but untimed. xy in chart-PNG natural pixels (x / multiplier).",
        },
        "charts": charts,
        "sglPrompts": [sgl_prompts.get(i, f"SGL item {i}") for i in range(1, 11)],
        "participants": [pinfo[p] for p in pids],
        "trials": trials,
    }
    dest = OUT_DATA / "chang2025.json"
    dest.write_text(json.dumps(out, separators=(",", ":")))
    print(
        f"wrote {dest.relative_to(ROOT)}: {len(charts)} charts, {len(pids)} participants, "
        f"{len(trials)} trials, {n_clicks} clicks, {dest.stat().st_size / 1e6:.1f} MB"
    )


if __name__ == "__main__":
    main()
