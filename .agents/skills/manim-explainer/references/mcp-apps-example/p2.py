from hostui import *
ENT = '      "entrypoints": [{ "type": "global" }]'
class P2(S):
    def construct(self): self.entry(); self.modes(); self.state()
    # ---- entry points
    def entry(self):
        L = ['{', '  "name": "browse_parts",', '  "_meta": {', '    "ui": {', '      "resourceUri": "ui://parts/library",', (ENT, {'"entrypoints"': TEAL, '"global"': TEAL}), '    }', '  }', '}']
        C = code(L, 32, -4.9, 2.5); C.shift(-C.get_center()[1] * UP); ln = C[5]; tail = VGroup(*C[6:]); up = C[5].get_center()[1] - C[6].get_center()[1]; up = 30 and charw(32) * 2.7
        tail.shift(up * UP)
        with self.say("b1") as q:
            self.play(LaggedStartMap(FadeIn, VGroup(*C[:5], *tail), lag_ratio=.12), run_time=1.3)
            self.until(q[1]); self.play(tail.animate.shift(up * DOWN), run_time=.45); self.play(Write(ln), run_time=1.1)
            self.until(q[2]); hl = SurroundingRectangle(ln, buff=.14).set_stroke(TEAL, 3); self.play(ShowCreation(hl), run_time=.7)
        H = Host(7.8, 6.0, center=[-2.75, 0, 0]); sv = server(("browse_parts",), 3.3).move_to([4.75, .4, 0])
        convs = VGroup(item("Nut sizes").move_to(H.p(.95, 1.35)), item("Pump repair").move_to(H.p(.95, 1.85)))
        it = item("Parts", icon=Part("nut", .3, .35, color=TEAL), color=INK).move_to(H.p(.95, .55)); comp = composer(5.5).move_to(H.p(4.85, 5.55))
        with self.say("b2", gap=.6) as q:
            chip = mono('"entrypoints"', 30, TEAL).move_to(ln[:13])
            self.play(FadeOut(C), FadeOut(hl), FadeIn(H), FadeIn(convs), FadeIn(comp), FadeIn(sv), run_time=.7)
            self.play(FadeIn(it, shift=.35 * DOWN), run_time=.6); r = SurroundingRectangle(it, buff=.05).set_stroke(TEAL, 4); self.play(ShowCreation(r), run_time=.5)
            cur = cursor().move_to([-1.5, -1.6, 0], aligned_edge=UL); self.until(q[1] - .5); self.play(FadeIn(cur), run_time=.1); self.click(cur, it.get_right() + .32 * LEFT, TEAL, .55)
            self.until(q[2]); arg = mono("{ }", 28, TEAL).move_to(H.win.get_right() + .55 * RIGHT); s, e = it.get_right() + .1 * RIGHT, sv.get_left()
            d = VGroup(Dot(radius=.09, fill_color=TEAL), mono("{ }", 26, TEAL).shift(.35 * UP)).move_to(s, aligned_edge=DOWN)
            self.play(d.animate.move_to([e[0] - .1, s[1] - .3, 0], aligned_edge=DOWN), run_time=1.0); self.play(FadeOut(d), sv.rows[0].animate.set_color(TEAL), run_time=.25)
            self.until(q[3] - .2); a = H.area(); P = library(a[0] - .3, a[1] - .3).move_to(a[2])
            self.play(pulse(e, H.win.get_right(), TEAL), run_time=.4); self.play(FadeIn(P, scale=1.5), FadeOut(comp), FadeOut(r), run_time=.8)
        # thread kind
        c1, c2 = convs; tt = code([('"type": "thread"', {'"thread"': TEAL})], 28, 2.6, 2.6)
        with self.say("b3", gap=.6) as q:
            self.play(FadeOut(sv), FadeOut(cur), run_time=.4)
            t0 = code([('"type": "global"', {'"global"': TEAL})], 28, 2.6, 2.6); self.play(FadeIn(t0), run_time=.4)
            comp2 = composer(2.6).move_to(H.p(3.4, 5.55)); m1 = bubble("Which nut fits?", 18).move_to(H.p(4.75, .6), aligned_edge=RIGHT); m2 = bubble("The dial broke", 18).move_to(H.p(4.75, .6), aligned_edge=RIGHT)
            on1, on2 = (box(1.6, .42, BUB, BUB, .09, 0).move_to(c) for c in (c1, c2))
            v1 = viewer(2.7, 5.5, "nut", .5, size=2.0).move_to(H.p(6.3, 3.0)); v2 = viewer(2.7, 5.5, "dial", .4, BRASS, "Dial", size=2.0).move_to(H.p(6.3, 3.0))
            self.until(q[1]); self.play(FadeOut(P), FadeOut(t0), FadeIn(tt), FadeIn(m1), FadeIn(comp2), FadeOut(it), run_time=.6)
            self.bring_to_front(c1); c1t, c2t = c1[1:], c2[1:]; self.add(on1, c1t); self.play(FadeIn(on1), c1t.animate.set_color(INK), FadeIn(v1, shift=.8 * LEFT), run_time=.7)
            tie = SurroundingRectangle(on1, buff=.04).set_stroke(TEAL, 4); self.play(ShowCreation(tie), v1[0].animate.set_stroke(TEAL, 5), Turn(v1.part, 1.4), run_time=1.0)
            self.until(q[2]); self.add(on2, c2t); tie2 = SurroundingRectangle(on2, buff=.04).set_stroke(TEAL, 4)
            self.play(FadeOut(on1), FadeIn(on2), c1t.animate.set_color(MUTE), c2t.animate.set_color(INK), FadeOut(m1), FadeIn(m2), FadeOut(v1), FadeIn(v2), FadeOut(tie), run_time=.6)
            self.play(ShowCreation(tie2), v2[0].animate.set_stroke(TEAL, 5), Turn(v2.part, 1.5), run_time=1.1)
        with self.say("b4", gap=.6) as q:
            sv2 = server(("browse_parts",), 3.3).move_to([4.75, .1, 0]); cur = cursor().move_to([-3.4, -2.2, 0], aligned_edge=UL)
            self.play(FadeOut(v2), FadeOut(tie2), FadeOut(m2), FadeOut(on2), c2t.animate.set_color(MUTE), FadeOut(tt), FadeIn(it), FadeIn(cur), FadeIn(sv2), run_time=.4)
            self.click(cur, it.get_right() + .32 * LEFT, TEAL, .5); ok = check(.34).next_to(it, RIGHT, buff=.25); self.play(FadeIn(ok), run_time=.2)
            self.until(q[1]); w = H.win.get_right() + .4 * UP; s = sv2.get_left() + .3 * UP; d = Dot(s, radius=.09, fill_color=RED); x1 = cross(.34).move_to(w + .3 * RIGHT)
            self.play(d.animate.move_to(w + .08 * RIGHT), run_time=.35, rate_func=rush_into); self.play(d.animate.move_to(w + 1.1 * RIGHT + .5 * DOWN).set_opacity(0), FadeIn(x1), run_time=.4)
            pg = viewer(2.6, 2.4, "nut", .6, title="M6 nut").move_to(H.p(4.9, 3.0)); self.until(q[2] - .3); self.play(FadeIn(pg), run_time=.3)
            d2 = Dot(pg.get_left(), radius=.09, fill_color=RED); t = it.get_right() + 1.0 * RIGHT + .45 * DOWN; x2 = cross(.34).move_to(t)
            self.play(d2.animate.move_to(t + .3 * RIGHT + .1 * DOWN), run_time=.35, rate_func=rush_into); self.play(d2.animate.shift(.7 * DOWN + .3 * RIGHT).set_opacity(0), FadeIn(x2), run_time=.4)
        self.clear_all()
    # ---- display modes
    def modes(self):
        xs = (-4.4, 0, 4.4); G = VGroup()
        for x, n in zip(xs, ("inline", "fullscreen", "pip")):
            h = Host(3.7, 2.7, side=.7, center=[x, .5, 0]); c = h.area()[2]
            v = dict(inline=lambda: viewer(1.7, 1.2, size=.75, title=None).move_to(h.p(1.75, 1.3)), fullscreen=lambda: library(2.8, 2.5, title=None, label=False).move_to(c), pip=lambda: viewer(1.1, .85, size=.55, title=None).move_to(h.p(2.95, .65)))[n]()
            chat = VGroup(box(1.1, .16, BUB, BUB, .08, 0).move_to(h.p(3.0, .3)), box(1.7, .16, BUB, BUB, .08, 0).move_to(h.p(1.75, 2.15))) if n != "fullscreen" else VGroup()
            if n == "pip": chat[0].move_to(h.p(1.5, .6)); chat.add(box(1.3, .16, BUB, BUB, .08, 0).move_to(h.p(1.55, 1.5)))
            lb = mono(n, 26, INK).move_to([x, -1.35, 0]); G.add(VGroup(h, chat, v, lb))
        with self.say("c1") as q:
            self.play(LaggedStart(*(FadeIn(g, shift=.2 * UP) for g in G), lag_ratio=.3), run_time=1.5)
            self.until(q[1]); self.play(FadeIn(veil(G[0])), FadeIn(veil(G[2])), G[1][3].animate.set_color(TEAL), G[1][0].win.animate.set_stroke(TEAL, 4), run_time=.7)
        self.clear_all(t=.4)
        def half(x): return Host(6.3, 3.9, side=1.1, center=[x, .75, 0])
        A, B = half(-3.55), half(3.55); la, lb = sans("Before", 34, MUTE).move_to([-3.55, 3.3, 0]), sans("Now", 34, TEAL).move_to([3.55, 3.3, 0])
        def rail(x, labels, col):
            pts = [x - 2.7 + 1.8 * i for i in range(4)]; ln = Line([pts[0], -1.85, 0], [pts[sum(map(bool, labels)) - 1], -1.85, 0], stroke_color=DIM, stroke_width=4)
            t = VGroup(*(VGroup(Dot([p, -1.85, 0], radius=.1, fill_color=DIM), sans(l, 20, MUTE).move_to([p, -2.3, 0])) for p, l in zip(pts, labels) if l)); return ln, t, pts
        la1, ta, pa = rail(-3.55, ("Fetch", "Draw", "Learn size", "Grow"), RED); lb1, tb, pb = rail(3.55, ("Fetch + size", "Draw", None, None), TEAL)
        for t in (*ta, *tb): cap(t[1], t[0].get_center()[0], -2.3)
        def lit(t, c): return AnimationGroup(t[0].animate.set_color(c), t[1].animate.set_color(INK))
        ca = A.area(); sm = library(2.3, 1.6, title=None, label=False).move_to(A.p(1.35, .6), aligned_edge=UL); big = library(4.95, 3.65, title=None, label=False).move_to(ca[2])
        with self.say("c2", gap=.5) as q:
            self.play(FadeIn(A), FadeIn(la), FadeIn(la1), FadeIn(ta), run_time=.5); self.play(lit(ta[0], INK), run_time=.3)
            self.until(.95); self.play(lit(ta[1], INK), FadeIn(sm), run_time=.45)
            self.until(q[1]); self.play(lit(ta[2], INK), run_time=.4)
            self.until(q[2]); self.play(Indicate(sm[0], color=PAGE, scale_factor=1.03), run_time=.6)
            self.until(q[3]); self.play(lit(ta[3], RED), ReplacementTransform(sm, big), run_time=1.0)
        cb = B.area(); big2 = library(4.95, 3.65, title=None, label=False).move_to(cb[2])
        meta = code([('"availableDisplayModes": ["inline", "fullscreen"],', {'"availableDisplayModes"': TEAL}), ('"preferredDisplayMode": "fullscreen"', {'"preferredDisplayMode"': TEAL})], 19, .55, -2.95)
        with self.say("c3", gap=.5) as q:
            self.play(FadeIn(B), FadeIn(lb), FadeIn(lb1), FadeIn(tb), run_time=.5); self.play(Write(meta), run_time=1.3)
            self.until(q[1]); self.play(lit(tb[0], TEAL), run_time=.5)
            self.until(q[2]); self.play(lit(tb[1], TEAL), FadeIn(big2), run_time=.6)
        with self.say("c4", gap=.7) as q:
            sm2 = library(2.3, 1.6, title=None, label=False).move_to(B.p(1.35, .6), aligned_edge=UL)
            self.until(q[1] - .1); self.play(ReplacementTransform(big2, sm2), meta[1].animate.set_opacity(.45), run_time=.8)
        self.clear_all()
    # ---- view state
    def state(self):
        def half(x): return Host(6.3, 4.4, side=1.1, center=[x, 1.0, 0])
        A, B = half(-3.55), half(3.55); la, lb = sans("Before", 34, MUTE).move_to([-3.55, 3.55, 0]), sans("Now", 34, TEAL).move_to([3.55, 3.55, 0])
        Y0, Y1 = .35, 2.75
        VA, VB = (viewer(4.6, 3.7, 'dial', Y0, BRASS, 'Dial', 2.6).move_to(h.area()[2]) for h in (A, B))
        ca, cb = (cursor().move_to(v.part.get_center() + .6 * LEFT, aligned_edge=UL) for v in (VA, VB))
        slot = box(4.2, .85, "#171C26", TEAL, .1, 2.5).move_to([3.55, -2.35, 0]); st = sans("kept by the host", 20, MUTE).next_to(slot, DOWN, buff=.15)
        num = ValueTracker(20); val = VGroup()
        def js(v): return code([(f'{{ "angle": {int(v)} }}', {str(int(v)): TEAL})], 28, 2.15, -2.24)
        val = js(20); val.add_updater(lambda m: m.become(js(num.get_value())))
        with self.say("d1") as q:
            self.play(FadeIn(A), FadeIn(B), FadeIn(la), FadeIn(lb), FadeIn(VA), FadeIn(VB), run_time=.7); self.play(FadeIn(ca), FadeIn(cb), run_time=.2)
            self.until(q[1]); r = max(1.6, self.q[2] - self.q[1] + 1.4)
            self.play(Turn(VA.part, Y1, .85), Turn(VB.part, Y1, .85), ca.animate.shift(1.7 * RIGHT + .25 * DOWN), cb.animate.shift(1.7 * RIGHT + .25 * DOWN),
                      FadeIn(slot, time_span=(r - 1.1, r - .6)), FadeIn(st, time_span=(r - 1.1, r - .6)), run_time=r)
            self.add(val); a, b = VB.get_bottom(), slot.get_top()
            self.play(num.animate.set_value(158), LaggedStart(*(pulse(a, b, TEAL, run_time=.5) for _ in range(4)), lag_ratio=.35), run_time=1.1)
        val.clear_updaters(); ew = lambda V: page(4.6, 3.7, None).move_to(V[0]); ea, eb = ew(VA), ew(VB)
        spin = VGroup(*(Arc(0, 1.5 * PI, radius=.28, stroke_color=PMUTE, stroke_width=6).move_to(V[0]) for V in (VA, VB)))
        with self.say("d2", gap=.7) as q:
            self.play(FadeIn(ea), FadeIn(eb), FadeOut(ca), FadeOut(cb), FadeIn(spin), run_time=.4)
            self.play(*(Rotate(s, -TAU) for s in spin), run_time=max(.6, q[1] - .45), rate_func=linear)
            self.until(q[1]); VA.part.pose(Y0, .62); self.play(FadeOut(ea), FadeOut(spin[0]), VA[0].animate.set_stroke(RED, 5), run_time=.5)
            self.until(q[2]); self.play(Rotate(spin[1], -TAU), run_time=max(.3, q[3] - q[2] - .3), rate_func=linear)
            self.play(pulse(slot.get_top(), VB.get_bottom(), TEAL, r=.12), run_time=.5); self.play(FadeOut(eb), FadeOut(spin[1]), VB[0].animate.set_stroke(TEAL, 5), run_time=.5)
        g = VGroup(B, VB, slot, val, st)
        with self.say("d3", gap=.8) as q:
            self.play(*(FadeOut(m) for m in (A, VA, la, lb)), run_time=.3)
            self.remove(*g); self.add(g); self.play(g.animate.shift(6.3 * LEFT), run_time=.6)
            md, sv = VGroup(box(2.6, .85, "#171C26", MUTE), sans("the model", 26)), VGroup(box(2.6, .85, "#171C26", MUTE), sans("your server", 26))
            md.move_to([4.2, -1.2, 0]); sv.move_to([4.2, -2.9, 0]); src = slot.get_right(); out = []
            for m, c in ((md, 0), (sv, 1)):
                e = m.get_left(); l = DashedLine(src, e, stroke_color=RED, stroke_width=4); out.append((m, l, cross(.36).move_to((src + e) / 2)))
            self.play(FadeIn(md), ShowCreation(out[0][1]), FadeIn(out[0][2]), run_time=.5)
            self.until(q[1]); self.play(FadeIn(sv), ShowCreation(out[1][1]), FadeIn(out[1][2]), run_time=.5)
            V2 = viewer(3.0, 2.5, 'dial', Y0, BRASS, 'Dial', 1.75).move_to([4.2, 1.95, 0]); s2 = VGroup(box(1.7, .7, "#171C26", TEAL, .1, 2.5), mono("null", 28, TEAL)).move_to([4.2, .2, 0])
            self.until(q[2]); self.play(FadeIn(V2, shift=.2 * UP), run_time=.5); self.play(FadeIn(s2), run_time=.4)
        self.clear_all()
