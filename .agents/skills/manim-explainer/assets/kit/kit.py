"""Text, code blocks, shapes and the scene base. Everything here is shared by every video."""
from manimlib import *
import contextlib, json, pathlib
from script import cue_words
HERE = pathlib.Path(__file__).resolve().parent
CUES = json.loads((HERE / "cues.json").read_text()) if (HERE / "cues.json").exists() else {}
BG, INK, MUTE, DIM = "#11141A", "#ECE9E2", "#8E96A6", "#566074"
TEAL, GOLD, RED = "#4FD1B0", "#F2B84B", "#FF6B5B"         # give each one a single meaning per video
CHROME, SIDE, EDGE, BUB = "#1B202B", "#151923", "#3C465A", "#2C3444"
MONO, SANS = "Geist Mono", "Inter"

def mono(s, size=26, color=INK, t2c={}, **kw): return Text(s, font=MONO, font_size=size, fill_color=color, t2c=t2c, **kw)
def sans(s, size=28, color=INK, **kw): return Text(s, font=SANS, font_size=size, fill_color=color, **kw)
def box(w, h, fill=CHROME, edge=EDGE, r=.14, sw=2, op=1):
    m = RoundedRectangle(w, h, corner_radius=r); m.set_fill(fill, op); m.set_stroke(edge, sw); return m
def dashed(w, h, color=MUTE, r=.12, sw=3, d=.13):
    g = VGroup(); a, b = w / 2 - r, h / 2 - r
    for p, q in (((-a, h/2), (a, h/2)), ((-a, -h/2), (a, -h/2)), ((-w/2, -b), (-w/2, b)), ((w/2, -b), (w/2, b))):
        p, q = np.array([*p, 0.]), np.array([*q, 0.]); n = max(1, round(np.linalg.norm(q - p) / (2 * d)))
        for k in range(n): g.add(Line(p + (q - p) * (k + .25) / n, p + (q - p) * (k + .75) / n))
    for x, y, t in ((a, b, 0), (-a, b, PI/2), (-a, -b, PI), (a, -b, 1.5*PI)): g.add(Arc(t, PI/2, radius=r, arc_center=[x, y, 0]))
    return g.set_stroke(color, sw)
_caph = {}
def cap(t, x, y, edge=None):
    """Place a line of text so its capitals are centred on y. Labels given the same y share a baseline."""
    f = (t.font, t.font_size)
    if f not in _caph: _caph[f] = Text("H", font=f[0], font_size=f[1]).get_height()
    glyphs = [c for c in t.text if not c.isspace()]      # sit on the first letter that has no tail and isn't punctuation
    i = next((i for i, c in enumerate(glyphs) if c.isalnum() and c not in "gjpqyQJ"), 0) if len(glyphs) == len(t) else 0
    t.move_to([x, y, 0], aligned_edge=ORIGIN if edge is None else edge); return t.shift((y - _caph[f] / 2 - t[i].get_bottom()[1]) * UP)
def at(m, x, y): return m.move_to([x, y, 0])
def left_at(m, x, y): return m.move_to([x, y, 0], aligned_edge=LEFT)
def cross(size=.24, color=RED): return VGroup(Line(UL, DR), Line(UR, DL)).set_stroke(color, 6).set_width(size)
def check(size=.26, color=TEAL): return Polyline([-.5, 0, 0], [-.12, -.4, 0], [.55, .45, 0], stroke_color=color, stroke_width=6).set_width(size)

_cw = {}
def charw(size):
    if size not in _cw: _cw[size] = (mono("M" * 21, size).get_width() - mono("M", size).get_width()) / 20
    return _cw[size]
def code(lines, size=26, x=0, y=0, lead=2.7, color=INK):
    """Lines of code on a fixed grid, top-left at (x, y). Each line: 'text' or ('text', {t2c})."""
    g, w = VGroup(), charw(size)
    for i, l in enumerate(lines):
        s, c = l if isinstance(l, tuple) else (l, {})
        body = s.lstrip(); t = mono("|" + body, size, color, t2c=c); bar = t[0]
        t.shift(np.array([x + (len(s) - len(body)) * w, y - i * w * lead - .12, 0]) - bar.get_center())
        g.add(VGroup(*t[1:]).shift(-w * RIGHT))
    return g
def veil(m, op=.78): return SurroundingRectangle(m, buff=.12).set_fill(BG, op).set_stroke(width=0)

def cursor(size=.42):
    P = [(0, 0), (0, -1), (.24, -.78), (.4, -1.14), (.56, -1.07), (.4, -.72), (.72, -.7)]
    m = Polygon(*[(a, b, 0) for a, b in P]); m.set_fill("#FFFFFF", 1).set_stroke("#11141A", 3); m.set_height(size)
    return m
def tip(cur, p): return cur.animate.move_to(p, aligned_edge=UL)
def ripple(p, color=INK, r=.42):
    c = Circle(radius=.05, stroke_color=color, stroke_width=5).move_to(p)
    return AnimationGroup(c.animate.set_width(2 * r).set_stroke(opacity=0), run_time=.5, remover=True)
def pulse(a, b, color=INK, r=.09, **kw):
    d = Dot(a, radius=r, fill_color=color); kw.setdefault("run_time", .8)
    return MoveAlongPath(d, Line(a, b), remover=True, **kw)

def estimate(key):
    """Timing for a line that has no voice yet, so scenes can be drafted before narrating."""
    n, cues = cue_words(key); return dict(dur=max(1.0, n / 3.0), starts=[0.0] + [i / 3.0 for i in cues])

class S(Scene):
    """Base scene. Name part n `class Pn(S)` in pn.py."""
    def setup(self):
        super().setup(); self.frame.set_field_of_view(4 * DEG)       # near-flat camera: no stretching at the edges
    @contextlib.contextmanager
    def say(self, key, gap=.45):
        """Play one narration line. Yields the cue times: q[0] is 0, q[1] is the first | in the line."""
        self.t0 = self.get_time(); q = CUES.get(key) or estimate(key)
        if key in CUES: self.add_sound(str(HERE / f"voice/{key}.wav"))
        self.marks = getattr(self, "marks", []) + [(key, round(self.t0, 3), q["dur"])]
        self.q = q["starts"]
        yield self.q
        self.until(q["dur"] + gap); self.marks[-1] += (round(self.get_time(), 3),)     # the finished picture
        (HERE / f"marks_{type(self).__name__}.json").write_text(json.dumps(self.marks))
    def until(self, t):
        """Wait until t seconds into the current line. Warns when the animation has already overrun it."""
        left = self.t0 + t - self.get_time()
        if left > 1 / 60: self.wait(left)
        elif left < -.35: print(f"  !! late by {-left:.2f}s at cue {t:.2f} in {self.marks[-1][0]}")
    def clear_all(self, *keep, t=.5):
        out = [m for m in self.mobjects if m is not self.frame and m not in keep]
        if out: self.play(*(FadeOut(m) for m in out), run_time=t)
    def click(self, cur, p, color=INK, t=.6):
        self.play(tip(cur, p), run_time=t); self.play(ripple(p, color), run_time=.35)
