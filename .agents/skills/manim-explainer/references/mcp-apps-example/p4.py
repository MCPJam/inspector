from hostui import *
class P4(S):
    def construct(self): self.both(); self.skip(); self.draft()
    def both(self):
        L = ['"_meta": {', ('  "ui": {', {'"ui"': TEAL}), '    "resourceUri": "ui://parts/library",', '    "entrypoints": [{ "type": "global" }]', '  },',
             ('  "openai/ui": {', {'"openai/ui"': GOLD}), '    "entrypoints": [{ "type": "global" }]', '  }', '}']
        C = code(L, 30, -6.0, 2.6); s = VGroup(*C[1:5]); o = VGroup(*C[5:8]); a = VGroup(C[0], C[8])
        C.shift(-C.get_center()[1] * UP)
        def tag(g, t, c):
            b = Line([3.1, g.get_top()[1], 0], [3.1, g.get_bottom()[1], 0], stroke_color=c, stroke_width=6); return VGroup(b, sans(t, 32, c).next_to(b, RIGHT, buff=.35))
        t1, t2 = tag(s, "any host", TEAL), tag(o, "ChatGPT", GOLD)
        with self.say("h1", gap=.6) as q:
            self.play(FadeIn(a), run_time=.5); self.until(q[1]); self.play(FadeIn(s, shift=.2 * RIGHT), run_time=.45); self.play(FadeIn(o, shift=.2 * RIGHT), run_time=.4)
            self.until(q[2]); self.play(ShowCreation(t1[0]), FadeIn(t1[1]), run_time=.6)
            self.until(q[3] - .9); self.play(ShowCreation(t2[0]), FadeIn(t2[1]), run_time=.6)
        self.clear_all()
    def skip(self):
        C = code(['"entrypoints": [', ('  { "type": "global" },', {'"global"': TEAL}), '  { "type": "com.example/kiosk" },', ('  { "type": "thread" }', {'"thread"': TEAL}), ']'], 36, -5.6, 1.9)
        C.shift(-C.get_center()[1] * UP)
        with self.say("h2", gap=.6) as q:
            self.play(FadeIn(C), run_time=.5); hl = SurroundingRectangle(C[1], buff=.13).set_stroke(TEAL, 4); hl.set_width(8.9, stretch=True).move_to([C[1].get_left()[0] - .15, C[1].get_center()[1], 0], aligned_edge=LEFT)
            x = 4.5; k = lambda i, m: m.move_to([x, C[i].get_center()[1], 0]); mv = lambda i: hl.animate.set_y(C[i].get_center()[1])
            self.play(ShowCreation(hl), run_time=.4); self.play(FadeIn(k(1, check(.4))), run_time=.25)
            self.play(mv(2).set_stroke(MUTE), run_time=.45); sk = sans("skipped", 28, MUTE); self.play(C[2].animate.set_opacity(.35), FadeIn(cap(sk, x + .25, C[2].get_center()[1])), run_time=.5)
            self.until(q[1] - .4); self.play(mv(3).set_stroke(TEAL), run_time=.45); self.play(FadeIn(k(3, check(.4))), run_time=.3)
        self.clear_all()
    def draft(self):
        def doc(x, t, sub, c):
            b = box(4.9, 4.7, "#171C26", c, .14, 3).move_to([x, .1, 0]); return VGroup(b, cap(sans(t, 34, c), x - 2.1, 1.85, LEFT), cap(sans(sub, 22, MUTE), x - 2.1, 1.35, LEFT))
        A, B = doc(-3.1, "Stable", "January 26, 2026", MUTE), doc(3.1, "Draft", "December 2026", TEAL); T = ("Entry points", "Display modes", "View state")
        def row(x, i, t, c, ok): y = .55 - .75 * i; m = (check(.32, TEAL) if ok else Line(.15 * LEFT, .15 * RIGHT, stroke_color=DIM, stroke_width=5)); return VGroup(m.move_to([x - 1.9, y, 0]), cap(sans(t, 28, c), x - 1.45, y, LEFT))
        ra, rb = VGroup(*(row(-3.1, i, t, DIM, False) for i, t in enumerate(T))), VGroup(*(row(3.1, i, t, INK, True) for i, t in enumerate(T)))
        with self.say("h3", gap=.6) as q:
            self.play(FadeIn(A), FadeIn(B), run_time=.6); self.until(q[1]); self.play(LaggedStart(*(FadeIn(r, shift=.15 * RIGHT) for r in rb), lag_ratio=.3), run_time=1.2)
            self.until(q[2]); self.play(LaggedStart(*(FadeIn(r) for r in ra), lag_ratio=.3), run_time=1.0)
        with self.say("h4", gap=1.0) as q:
            self.play(FadeOut(A), FadeOut(ra), FadeOut(rb), B.animate.shift(3.1 * LEFT), run_time=.6)
            names = VGroup(*(mono(f'"{t}"', 34, INK) for t in ("global", "thread"))); names[0].move_to([1.0, .45, 0], aligned_edge=LEFT); names[1].move_to([1.0, -.3, 0], aligned_edge=LEFT)
            names.shift(3.1 * LEFT); self.play(FadeIn(names), run_time=.4); self.until(q[1] - .1); f = mono('"file"', 34, TEAL).move_to([1.0, -1.15, 0], aligned_edge=LEFT); ds = dashed(4.6, .78, TEAL).move_to([3.1, -1.15, 0]); r = sans("reserved", 24, MUTE).move_to([4.95, -1.15, 0], aligned_edge=RIGHT)
            for m in (f, ds, r): m.shift(3.1 * LEFT)
            self.play(ShowCreation(ds, lag_ratio=.02), FadeIn(f), FadeIn(r), run_time=.9)
            self.until(q[2] - .6); self.play(VGroup(B, names, f, ds, r).animate.shift(3.1 * RIGHT), run_time=.6); V = page(4.9, 4.7, "dial.stl").move_to([-3.1, .1, 0]); V[0].set_stroke(GOLD, 5); d = Part("dial", 2.7, -.5, color=BRASS).move_to([-3.1, -.1, 0]).pose(); lb = sans("ChatGPT on desktop", 28, GOLD).move_to([-3.1, 2.85, 0])
            self.play(FadeIn(V), FadeIn(d), FadeIn(lb), run_time=.6); self.play(Turn(d, 1.6), run_time=2.6)
        self.clear_all()
        src = VGroup(mono("github.com/modelcontextprotocol/ext-apps", 28, TEAL), mono("github.com/openai/mcp-extensions", 28, GOLD)).arrange(DOWN, buff=.4, aligned_edge=LEFT).move_to(ORIGIN)
        self.play(FadeIn(src), run_time=.6); self.wait(2.0); self.play(FadeOut(src), run_time=.6)
