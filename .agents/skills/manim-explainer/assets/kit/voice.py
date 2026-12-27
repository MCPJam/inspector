"""Narrate lines.py with ZONOS3-Mini. Writes voice/*.wav and cues.json.

python voice.py            voice every new or changed line (it starts and stops its own server)
python voice.py a1 b2      re-voice these lines with fresh seeds
python voice.py --voices   list the narrators
ZONOS_PORT=1929 python voice.py    use a server that is already running

Each line gets three takes. The take whose transcript matches the script best is kept, and each | in the
line is timed to the word after it."""
import contextlib, json, os, pathlib, re, shutil, signal, socket, subprocess, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor
import numpy as np, soundfile as sf
from script import LINES, VOICE, cue_words, plain, words
os.chdir(pathlib.Path(__file__).resolve().parent)
ZONOS = pathlib.Path(os.environ.get("ZONOS_HOME", "~/.cache/zonos3")).expanduser()
MODEL = os.path.expanduser(os.environ.get("WHISPER_MODEL", "~/.cache/hyperframes/whisper/models/ggml-small.en.bin"))
NTAKES, REDO = 3, {a for a in sys.argv[1:] if not a.startswith("-")}

@contextlib.contextmanager
def server():
    if os.environ.get("ZONOS_PORT"): yield int(os.environ["ZONOS_PORT"]); return
    with socket.socket() as s: s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]
    log = open("zonos.log", "w"); p = subprocess.Popen([ZONOS / "serve.sh", "--port", str(port)], stdout=log, stderr=log, start_new_session=True)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))
    try:
        for _ in range(240):
            if p.poll() is not None: sys.exit("The voice server stopped while starting. See zonos.log.")
            try: socket.create_connection(("127.0.0.1", port), 1).close(); break
            except OSError: time.sleep(.5)
        else: sys.exit("The voice server did not answer within 2 minutes. See zonos.log.")
        yield port
    finally:
        with contextlib.suppress(ProcessLookupError): os.killpg(p.pid, signal.SIGTERM)
        with contextlib.suppress(subprocess.TimeoutExpired): p.wait(15)

def align(a, b):
    """word errors between script a and transcript b, and script index -> transcript index"""
    D = np.zeros((len(a) + 1, len(b) + 1), int); D[:, 0] = range(len(a) + 1); D[0] = range(len(b) + 1)
    for i in range(len(a)):
        for j in range(len(b)): D[i+1, j+1] = min(D[i, j+1] + 1, D[i+1, j] + 1, D[i, j] + (a[i] != b[j]))
    i, j, m = len(a), len(b), {}
    while i and j:
        if D[i, j] == D[i-1, j-1] + (a[i-1] != b[j-1]): i -= 1; j -= 1; m[i] = j
        elif D[i, j] == D[i-1, j] + 1: i -= 1
        else: j -= 1
    return int(D[-1, -1]), m

def speak(port, k, s):
    f = f"takes/{k}_{s}.wav"
    if os.path.exists(f): return
    body = dict(text=plain(k), speaker_embedding_id=VOICE, speaker_mode="embedding", stream=False, format="wav", seed=s)
    r = urllib.request.Request(f"http://127.0.0.1:{port}/v2/generate", json.dumps(body).encode(), {"Content-Type": "application/json"})
    d = urllib.request.urlopen(r, timeout=180).read()
    if not d: sys.exit(f"The voice server returned no audio for {k}.")
    open(f, "wb").write(d)

def hear(k, s):
    """Trim one take, transcribe it, and time the cue words."""
    a, sr = sf.read(f"takes/{k}_{s}.wav"); nz = np.where(np.abs(a) > .012)[0]
    if not len(nz): return dict(k=k, s=s, err=999, dur=1.0, starts=[0.0], heard="(silence)", guessed=0)
    a = a[max(0, nz[0] - int(.03 * sr)):nz[-1] + int(.14 * sr)].copy(); n = int(.02 * sr)
    a[:n] *= np.linspace(0, 1, n); a[-3*n:] *= np.linspace(1, 0, 3*n); b = f"takes/{k}_{s}.trim"; sf.write(b + ".wav", a, sr)
    if not os.path.exists(b + ".json"):
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", b + ".wav", "-ar", "16000", "-ac", "1", b + ".16k.wav"], check=True)
        subprocess.run(["whisper-cli", "-m", MODEL, "-t", "3", "-np", "-nfa", "-dtw", "small.en", "-ojf", "-of", b, "-f", b + ".16k.wav"], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    W = []
    for t in (t for seg in json.load(open(b + ".json"))["transcription"] for t in seg["tokens"]):
        if t["text"].startswith("[_"): continue
        if t["text"].startswith(" ") or not W: W.append(["", t["t_dtw"] / 100])
        W[-1][0] += t["text"]
    H = [(w, t) for x, t in W for w in words(x)]; A = words(plain(k)); err, m = align(A, [w for w, _ in H])
    # a product name split in two ("chat gpt") is a spelling difference, not a misreading
    if "".join(A) == "".join(w for w, _ in H): err = 0
    dur, h = len(a) / sr, int(.01 * sr); env = np.array([np.abs(a[i:i+h]).max() for i in range(0, len(a) - h, h)]); st, guessed = [0.0], 0
    for i in cue_words(k)[1]:
        if i not in m: st.append(round(dur * i / len(A), 2)); guessed += 1; continue     # not heard: estimate, never drop the cue
        t = H[m[i]][1]; lo, hi = max(0, int(t * 100) - 45), max(1, int(t * 100) + 12)    # snap to the end of the pause before the word
        q = np.convolve(env, np.ones(5) / 5, "same")[lo:hi]
        if not len(q): st.append(round(t, 2)); continue
        j = lo + int(q.argmin())
        while j < len(env) - 1 and env[j] < max(.03, 2 * q.min()): j += 1
        st.append(round(j * .01, 2))
    return dict(k=k, s=s, err=err, dur=round(dur, 3), starts=st, heard=" ".join(w for w, _ in H), guessed=guessed)

def main():
    if "--voices" in sys.argv: print((ZONOS / "repo/assets/default_voices/README.md").read_text()); return
    if REDO - set(LINES): sys.exit(f"Not in lines.py: {', '.join(sorted(REDO - set(LINES)))}")
    os.makedirs("takes", exist_ok=True); os.makedirs("voice", exist_ok=True)
    state = json.load(open("takes/state.json")) if os.path.exists("takes/state.json") else {}
    todo = {}
    for k in LINES:
        old = state.get(k, {}); same = old.get("text") == plain(k) and old.get("voice") == VOICE; base = old.get("base", 0) if same else 0
        if k in REDO and same: base += NTAKES
        seeds = range(base + 1, base + 1 + NTAKES); state[k] = dict(text=plain(k), voice=VOICE, base=base); todo[k] = seeds
        if not same: [f.unlink() for f in pathlib.Path("takes").glob(f"{k}_*")]
    json.dump(state, open("takes/state.json", "w"), indent=0)
    jobs = [(k, s) for k, ss in todo.items() for s in ss]; need = [j for j in jobs if not os.path.exists(f"takes/{j[0]}_{j[1]}.wav")]
    if need:
        with server() as port, ThreadPoolExecutor(4) as p: list(p.map(lambda j: speak(port, *j), need))
    with ThreadPoolExecutor(5) as p: R = list(p.map(lambda j: hear(*j), jobs))
    rate = np.median([len(words(plain(r["k"]))) / r["dur"] for r in R]); cues, bad = {}, []
    for k in LINES:
        T = [r for r in R if r["k"] == k]; r = min(T, key=lambda r: (r["err"], r["guessed"], abs(np.log(len(words(plain(k))) / r["dur"] / rate))))
        a, sr = sf.read(f"takes/{k}_{r['s']}.trim.wav"); act = a[np.abs(a) > .02]
        if len(act): a *= .1 / np.sqrt((act ** 2).mean()); a *= min(1, .95 / np.abs(a).max())
        sf.write(f"voice/{k}.wav", a, sr); cues[k] = dict(dur=r["dur"], starts=r["starts"])
        if r["err"] or r["guessed"]: bad.append(k)
        print(f"{k:4} {r['dur']:6.2f}s  cues {r['starts'][1:]}", f"\n     CHECK {r['err']} word(s) differ, {r['guessed']} cue(s) estimated. Heard: {r['heard']}" if k in bad else "")
    json.dump(cues, open("cues.json", "w"), indent=0)
    print(f"Speech {sum(c['dur'] for c in cues.values()):.1f}s, {rate:.2f} words/s.", f"Look at: {' '.join(bad)}" if bad else "Every line matches the script.")
if __name__ == "__main__": main()
