"""Join the rendered parts, level the sound and add subtitles: ../<folder name>.mp4 and .srt"""
import json, re, subprocess
from parts import HERE, N, OUT, SRT, probe, timeline
from script import LINES, plain
P = [probe(n) for n in N]
if len({p[1] for p in P}) > 1: raise SystemExit("The parts differ in size or frame rate, so some are drafts. Run ./render.sh with no arguments.")
C = json.loads((HERE / "cues.json").read_text()); T = timeline()
if missing := set(LINES) - {k for k, *_ in T}: raise SystemExit(f"No scene says: {', '.join(sorted(missing))}")
def split(s):
    """Subtitle-sized pieces: short sentences together, long ones cut at a comma near the middle."""
    out = []
    for p in re.split(r"(?<=[.?!])\s+", s.strip()):
        cut = [m.end() for m in re.finditer(r", ", p)] if len(p) > 84 else []
        if cut: c = min(cut, key=lambda i: abs(i - len(p) / 2)); out += [p[:c].strip(), p[c:].strip()]
        elif out and len(out[-1]) + len(p) < 46: out[-1] += " " + p
        else: out.append(p)
    return out
subs = []
for k, t, d, _ in T:
    g = split(plain(k)); tot = sum(map(len, g)); x = 0; st = list(C[k]["starts"])
    for s in g:
        a = d * x / tot; x += len(s); b = d * x / tot; near = min(st, key=lambda q: abs(q - a))
        if snap := abs(near - a) < .9: st = [q for q in st if q > near] or [1e9]  # one cue starts one subtitle
        subs.append([t + (near if snap else a), t + b, s])
for i in range(len(subs) - 1): subs[i][1] = min(max(subs[i][1], min(subs[i+1][0] - .02, subs[i][1] + .6)), subs[i+1][0] - .02)
f = lambda t: f"{int(t//3600):02}:{int(t//60%60):02}:{int(t%60):02},{int(t%1*1000):03}"
SRT.write_text("\n".join(f"{i+1}\n{f(a)} --> {f(b)}\n{g}\n" for i, (a, b, g) in enumerate(subs)))
ins = sum((["-i", HERE / f"videos/P{n}.mp4"] for n in N), []); r = range(len(N))
fc = ";".join(f"[{i}:a]apad,atrim=0:{P[i][0]}[a{i}]" for i in r) + ";" + "".join(f"[{i}:v][a{i}]" for i in r) + f"concat=n={len(N)}:v=1:a=1[v][a];[a]loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[ao]"
subprocess.check_call(["ffmpeg", "-y", "-loglevel", "error", *ins, "-i", SRT, "-filter_complex", fc, "-map", "[v]", "-map", "[ao]", "-map", f"{len(N)}:s", "-c:v", "libx264", "-crf", "17", "-preset", "medium", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-c:s", "mov_text", "-metadata:s:s:0", "language=eng", "-movflags", "+faststart", OUT])
s = sum(p[0] for p in P); print(f"{OUT}  {int(s//60)} min {s%60:.0f} s, {P[0][1][0]}x{P[0][1][1]}")
