"""Optional props: a chat product (host window, sidebar, bubbles, app page, server box) and small 3D parts."""
from kit import *
PAGE, PINK, PMUTE = "#ECE8DD", "#252A35", "#8B8779"       # an app page is light, so it reads apart from the host
STEEL, BRASS, SLATE = "#8FA6C4", "#D3A046", "#6E7F99"

# ---------- small 3D parts, projected and shaded by hand ----------
def _ring(f, n): return [f(TAU * i / n) for i in range(n + 1)]
def _hex(R): return lambda t: R * math.cos(PI / 6) / math.cos((t % (PI / 3)) - PI / 6)
def _p(r, t, z): return (r * math.cos(t), r * math.sin(t), z)
def _prism(rf, n, z0, z1, hole=None, r1f=None):
    r1f = r1f or rf; T = [TAU * i / n for i in range(n + 1)]; F = []
    if hole: F += [[_p(hole, a, z1), _p(hole, b, z1), _p(hole, b, z0), _p(hole, a, z0)] for a, b in zip(T, T[1:])]
    F += [[_p(rf(a), a, z0), _p(rf(b), b, z0), _p(r1f(b), b, z1), _p(r1f(a), a, z1)] for a, b in zip(T, T[1:])]
    if hole: F += [[_p(hole, a, z1), _p(rf(a), a, z1), _p(rf(b), b, z1), _p(hole, b, z1)] for a, b in zip(T, T[1:])]
    else: F += [[_p(r1f(t), t, z1) for t in T[:-1]]]
    return F
SOLID = dict(
    nut=_prism(_hex(1), 24, -.38, .38, hole=.52),
    bolt=_prism(lambda t: .36, 20, -1.25, .3) + _prism(_hex(.85), 6, .3, .85),
    key=[
        [(-.85, -.85, -.5), (.85, -.85, -.5), (.6, -.6, .45), (-.6, -.6, .45)], [(.85, -.85, -.5), (.85, .85, -.5), (.6, .6, .45), (.6, -.6, .45)],
        [(.85, .85, -.5), (-.85, .85, -.5), (-.6, .6, .45), (.6, .6, .45)], [(-.85, .85, -.5), (-.85, -.85, -.5), (-.6, -.6, .45), (-.6, .6, .45)],
        [(-.6, -.6, .45), (.6, -.6, .45), (.6, .6, .45), (-.6, .6, .45)]],
    dial=_prism(lambda t: .95 + .035 * (round(t / TAU * 36) % 2), 36, -.45, .2) + _prism(lambda t: .72, 36, .2, .5) + [[(-.06, .15, .5), (.06, .15, .5), (.06, .62, .5), (-.06, .62, .5)]],
)
LIGHT = np.array([-.35, .75, .56]); LIGHT = LIGHT / np.linalg.norm(LIGHT)
class Part(VGroup):
    """A solid that reads its place and size from an invisible socket, so it can be moved, scaled and turned at once."""
    def __init__(self, kind="nut", size=1.0, yaw=.35, pitch=.62, color=STEEL):
        self.F = [np.array(f, float) for f in SOLID[kind]]; self.kind, self.color3 = kind, color
        self.N = [np.cross(f[1] - f[0], f[2] - f[1]) for f in self.F]; self.N = [n / np.linalg.norm(n) for n in self.N]
        self.sock = Square(1).set_width(size).set_stroke(width=0).set_fill(opacity=0)
        self.faces = VGroup(*(VMobject().set_points_as_corners([*f, f[0]]) for f in self.F))
        super().__init__(self.sock, self.faces); self.pose(yaw, pitch)
    def pose(self, yaw=None, pitch=None):
        self.yaw = self.yaw if yaw is None else yaw; self.pitch = self.pitch if pitch is None else pitch
        c, s, cp, sp = math.cos(self.yaw), math.sin(self.yaw), math.cos(self.pitch), math.sin(self.pitch)
        R = np.array([[c, -s, 0], [s * sp, c * sp, cp], [-s * cp, -c * cp, sp]])          # x right, y up, z to viewer
        k, o = self.sock.get_width() / 2.1, self.sock.get_center(); base = np.array(hex_to_rgb(self.color3))
        for f, n, m in zip(self.F, self.N, self.faces):
            nv = R @ n
            if nv[2] <= .001: m.set_points_as_corners([o] * (len(f) + 1)); m.set_fill(opacity=0); m.set_stroke(width=0); continue
            q = (R @ f.T).T * k; q[:, 2] = 0; q = q + o
            l = .42 + .62 * max(0, nv @ LIGHT); col = rgb_to_hex(np.clip(base * l + .10 * max(0, l - .8), 0, 1))
            if self.kind == "dial" and f is self.F[-1]: col = "#F6F2E6"
            m.set_points_as_corners([*q, q[0]]); m.set_fill(col, 1); m.set_stroke(col, 1)
        return self
def Turn(part, yaw, pitch=None, **kw):
    y0, p0 = part.yaw, part.pitch; p1 = p0 if pitch is None else pitch
    return UpdateFromAlphaFunc(part, lambda m, a: m.pose(y0 + (yaw - y0) * a, p0 + (p1 - p0) * a), **kw)

# ---------- interface pieces ----------
def page(w, h, title="Parts", r=.1):
    b = box(w, h, PAGE, "#CFC9BA", r, 1.5); g = VGroup(b)
    if title: g.add(cap(sans(title, 20, PINK, weight="BOLD"), b.get_left()[0] + .22, b.get_top()[1] - .27, LEFT))
    return g
def viewer(w, h, kind="nut", yaw=.35, color=STEEL, title="M6 nut", size=None):
    g = page(w, h, title); p = Part(kind, size or min(w, h - .4) * .62, yaw, color=color); p.shift(.12 * DOWN); g.add(p); g.part = p; return g
LIB = [("nut", STEEL, .35, "M6 nut"), ("bolt", STEEL, .5, "M6 bolt"), ("dial", BRASS, .3, "Dial"), ("key", SLATE, .5, "Keycap"), ("nut", BRASS, .9, "M8 nut"), ("dial", SLATE, 1.2, "Knob")]
def library(w, h, cols=3, rows=2, label=True, title="Parts library", fs=17):
    g = page(w, h, title); hd = .5 if title else .15; cw, ch = (w - .3) / cols, (h - hd - .15) / rows
    for i in range(cols * rows):
        k, c, y, n = LIB[i % 6]; o = g[0].get_corner(UL) + np.array([.15 + cw * (i % cols + .5), -hd - ch * (i // cols + .5), 0])
        t = box(cw - .12, ch - .12, "#F8F5EC", "#DAD4C5", .08, 1).move_to(o); p = Part(k, min(cw, ch) * .52, y, color=c).move_to(o + (.1 if label else 0) * UP).pose()
        g.add(t, p)
        if label: g.add(cap(sans(n, fs, PINK), o[0], o[1] - ch * .5 + .2))
    return g
class Host(VGroup):
    """The product around the page: sidebar on the left, a conversation on the right."""
    def __init__(self, w=8.6, h=5.8, side=1.9, center=ORIGIN):
        self.win = box(w, h, CHROME, EDGE, .18, 2.5); self.w, self.h, self.side = w, h, side
        self.sb = box(side, h - .06, SIDE, SIDE, .16, 0).move_to(self.win.get_left() + .03 * RIGHT, aligned_edge=LEFT) if side else VGroup()
        super().__init__(self.win, self.sb); self.move_to(center)
    def p(self, x, y): return self.win.get_corner(UL) + np.array([x, -y, 0])
    def area(self): return (self.w - self.side, self.h, self.p(self.side + (self.w - self.side) / 2, self.h / 2))
def item(text, w=1.6, icon=None, color=MUTE, fs=18, on=False):
    b = box(w, .42, BUB if on else SIDE, BUB if on else SIDE, .09, 0); g = VGroup(b); x = b.get_left()[0] + .14
    if icon: icon.move_to([x + .13, b.get_center()[1], 0]); [m.pose() for m in [icon] if isinstance(m, Part)]; g.add(icon); x += .36
    g.add(cap(sans(text, fs, color), x, b.get_center()[1], LEFT)); return g
def bubble(text, fs=20, fill=BUB, color=INK):
    t = sans(text, fs, color); b = box(t.get_width() + .4, .5, fill, fill, .2, 0); cap(t, 0, 0); return VGroup(b, t)
def composer(w, text="Message", color=DIM, fs=19):
    b = box(w, .55, "#232936", EDGE, .26, 1.5); return VGroup(b, cap(sans(text, fs, color), b.get_left()[0] + .28, b.get_center()[1], LEFT))
def server(names=("show_part",), w=2.7):
    h = .75 + .5 * len(names); b = box(w, h, "#171C26", MUTE, .1, 2); g = VGroup(b, at(sans("your server", 20, MUTE), 0, h / 2 - .3))
    g.rows = VGroup(*(at(mono(n, 20, INK), 0, h / 2 - .8 - .5 * i) for i, n in enumerate(names))); g.add(g.rows); return g
