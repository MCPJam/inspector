"""Check the finished video, not the sources. Listens to each line where the timeline says it is, measures
loudness, and saves a still of the finished picture of every line to check/stills-*.png."""
import os, re, shutil, subprocess
from concurrent.futures import ThreadPoolExecutor
from parts import HERE, OUT, SRT, timeline
from script import plain, words
from voice import MODEL, align
C = HERE / "check"; shutil.rmtree(C, ignore_errors=True); C.mkdir(); T = timeline()
run = lambda *a: subprocess.run([str(x) for x in a], capture_output=True, text=True)
run("ffmpeg", "-y", "-i", OUT, "-ar", 16000, "-ac", 1, C / "all.wav")
def listen(x):
    k, t, d, _ = x; w = C / f"{k}.wav"; run("ffmpeg", "-y", "-ss", f"{max(0, t - .1):.3f}", "-t", f"{d + .25:.3f}", "-i", C / "all.wav", w)
    h = words(run("whisper-cli", "-m", MODEL, "-t", 3, "-np", "-nt", "-f", w).stdout); a = words(plain(k))
    return k, 0 if "".join(a) == "".join(h) else align(a, h)[0], " ".join(h)
def still(x):
    i, (*_, e) = x; run("ffmpeg", "-y", "-ss", f"{e - .06:.3f}", "-i", OUT, "-frames:v", 1, "-vf", "scale=960:-1", C / f"s{i:03}.png")
with ThreadPoolExecutor(5) as p: L = list(p.map(listen, T)); list(p.map(still, enumerate(T)))
run("ffmpeg", "-y", "-i", C / "s%03d.png", "-vf", "tile=2x4:padding=6", C / "stills-%d.png")
bad = [x for x in L if x[1]]
print(f"Narration: {len(L) - len(bad)} of {len(L)} lines heard exactly as written, in place.")
for k, e, h in bad: print(f"  {k}: {e} word(s) differ\n     script: {plain(k)}\n     heard:  {h}")
sec = lambda s: sum(float(v) * m for v, m in zip(s.replace(",", ".").split(":"), (3600, 60, 1)))
S = [(sec(a), sec(b)) for a, b in re.findall(r"(\S+) --> (\S+)", SRT.read_text())]
print(f"Subtitles: {len(S)}, {sum(b - a < .6 for a, b in S)} too short to read, {sum(S[i][1] > S[i+1][0] for i in range(len(S) - 1))} overlapping.")
e = run("ffmpeg", "-hide_banner", "-nostats", "-i", OUT, "-af", "ebur128=peak=true", "-f", "null", "-").stderr.split("Summary:")[-1]
print("Loudness:", re.search(r"I:\s+(\S+ LUFS)", e)[1], "(aim for about -16), peak", re.search(r"Peak:\s+(\S+ dBFS)", e)[1])
for w in C.glob("*.wav"): w.unlink()
for s in C.glob("s[0-9]*.png"): s.unlink()
print("Look at:", *sorted(f"check/{x.name}" for x in C.glob("stills-*.png")))
