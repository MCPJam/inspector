"""Shared by build.py and check.py: the rendered parts and where each line falls in the finished video."""
import json, pathlib, re, subprocess
HERE = pathlib.Path(__file__).resolve().parent
N = sorted(int(m[1]) for f in HERE.glob("p*.py") if (m := re.fullmatch(r"p(\d+)\.py", f.name)))
OUT = HERE.parent / f"{HERE.parent.name}.mp4"; SRT = OUT.with_suffix(".srt")
def probe(n):
    f = HERE / f"videos/P{n}.mp4"
    if not f.exists(): raise SystemExit(f"videos/P{n}.mp4 is missing. Its scene failed: see log{n}.txt.")
    s = json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries", "stream=duration,width,height,r_frame_rate", "-of", "json", f]))["streams"][0]
    return float(s["duration"]), (s["width"], s["height"], s["r_frame_rate"])
def timeline():
    """[(line key, start, length of the speech, when its picture is finished)] in the finished video"""
    off, L = 0, []
    for n in N: L += [(k, off + t, d, off + e) for k, t, d, e in json.loads((HERE / f"marks_P{n}.json").read_text())]; off += probe(n)[0]
    return L
