from hostui import *
class P1(S):
    def construct(self): self.what(); self.gaps(); self.names()
    def what(self):
        H = Host(8.4, 6.2, center=[-2.35, 0, 0]); sv = server(("show_part",), 2.9).move_to([5.0, .9, 0])
        comp = composer(5.9).move_to(H.p(1.9 + 3.25, 5.75)); convs = VGroup(item("New chat").move_to(H.p(.95, .5)), item("Old chat").move_to(H.p(.95, 1.0)))
        ask = bubble("Show me the M6 nut").move_to(H.p(8.1, .6), aligned_edge=RIGHT)
        call = mono("show_part", 20, MUTE).move_to(H.p(2.25, 1.25), aligned_edge=LEFT)
        V = viewer(4.4, 3.2, yaw=-.4).move_to(H.p(2.25, 3.35), aligned_edge=LEFT)
        with self.say("a1") as q:
            self.play(FadeIn(H, scale=1.04), FadeIn(convs), FadeIn(comp), run_time=.8); self.play(FadeIn(sv, shift=.2 * LEFT), run_time=.5)
            self.until(q[1]); self.play(FadeIn(ask, shift=.3 * UP), run_time=.5)
            self.until(q[2]); a, b = call.get_right() + .2 * RIGHT, sv.get_left()
            self.play(FadeIn(call), run_time=.25); self.play(pulse(a, b), run_time=.7); self.play(sv.rows[0].animate.set_color(TEAL), run_time=.2)
            self.until(q[3] - .1); self.play(pulse(b, V.get_right(), TEAL), run_time=.6)
            self.play(FadeIn(V, scale=1.6), run_time=.6); self.play(Turn(V.part, .7), run_time=.9)
        with self.say("a2", gap=.3) as q:
            ring = H.win.copy().set_fill(opacity=0).set_stroke(INK, 5); lb = sans("the host", 28).next_to(H, UP, buff=.12)
            lb2 = sans("the page", 28).next_to(V, RIGHT, buff=.2)
            self.play(ShowCreation(ring), FadeIn(lb), Turn(V.part, 1.5), run_time=1.2)
            self.play(FadeIn(lb2), V[0].animate.set_stroke(TEAL, 5), Turn(V.part, 2.1), run_time=.9)
            self.until(q[2]); self.play(FadeOut(ring), FadeOut(lb), FadeOut(lb2), FadeOut(call), FadeOut(ask), FadeOut(V), FadeOut(sv), run_time=.6)
        self.H, self.convs, self.comp = H, convs, comp
    def gaps(self):
        H = self.H; slot = dashed(1.6, .44).move_to(H.p(.95, 1.62)); cur = cursor().move_to([-1.0, -1.2, 0], aligned_edge=UL)
        n = VGroup(*(sans(str(i), 60, DIM).move_to([3.0, 1.6, 0]) for i in (1, 2, 3)))
        def note(i, *ls):
            g = VGroup(*(sans(l, 34) for l in ls)).arrange(DOWN, buff=.18, aligned_edge=LEFT).move_to([2.75, .3, 0], aligned_edge=LEFT)
            k = sans(str(i), 54, DIM).next_to(g, UP, buff=.35, aligned_edge=LEFT); return VGroup(k, g)
        N = [note(1, "You can't", "open it yourself"), note(2, "The host learns", "its size late"), note(3, "A reload", "wipes your work")]
        with self.say("a3") as q:
            self.play(FadeIn(slot), FadeIn(cur), FadeIn(N[0]), run_time=.5); p = slot.get_center()
            self.play(tip(cur, p), run_time=.8); self.play(ripple(p, RED), slot.animate.set_stroke(RED), WiggleOutThenIn(slot, scale_value=1.05), run_time=.6)
        a = H.area(); full = dashed(6.1, 5.0, RED).move_to(a[2] + .28 * UP); full.set_x(a[2][0])
        small = library(3.0, 2.2, fs=11, title=None, label=False).move_to(full.get_corner(UL) + np.array([.0, -.0, 0]), aligned_edge=UL)
        with self.say("a4") as q:
            self.play(FadeOut(slot), FadeOut(cur), FadeOut(N[0]), FadeIn(N[1]), FadeIn(small), run_time=.6)
            self.until(1.6); self.play(ShowCreation(full, lag_ratio=.02), run_time=1.2)
        V = viewer(5.6, 4.2, 'dial', .35, BRASS, 'Dial').move_to(a[2] + .28 * UP); hand = cursor().move_to(V.part.get_center() + .5 * LEFT, aligned_edge=UL)
        with self.say("a5", gap=.7) as q:
            self.play(FadeOut(small), FadeOut(full), FadeIn(V), FadeOut(N[1]), FadeIn(N[2]), run_time=.45); self.play(FadeIn(hand), run_time=.15)
            self.play(Turn(V.part, 2.9, .95), hand.animate.shift(1.5 * RIGHT + .3 * DOWN), run_time=max(.8, q[1] - .9))
            self.until(q[1] - .1); blank = page(5.6, 4.2, None).move_to(V)
            self.play(FadeIn(blank), FadeOut(hand), run_time=.25); V.part.pose(.35, .62); self.play(FadeOut(blank), V[0].animate.set_stroke(RED, 5), run_time=.45)
        self.clear_all(t=.45)
    def names(self):
        T = [("Entry points", "open it yourself"), ("Display modes", "know the size early"), ("View state", "keep your work")]
        G = VGroup()
        for i, (t, s) in enumerate(T):
            g = VGroup(sans(str(i + 1), 54, DIM), sans(t, 54, TEAL), sans(s, 34, MUTE)); y = 1.5 - 1.35 * i
            cap(g[0], -5.2, y, LEFT); cap(g[1], -4.2, y, LEFT); cap(g[2], 1.2, y, LEFT); G.add(g)
        f = mono("ext-apps 2.2.0 · December 16, 2026", 24, MUTE).move_to([-5.2, -3.0, 0], aligned_edge=LEFT)
        with self.say("a6", gap=.9) as q:
            self.play(FadeIn(f), run_time=.4); self.until(max(.5, q[1] - .8))
            self.play(LaggedStart(*(FadeIn(g, shift=.25 * RIGHT) for g in G), lag_ratio=.45), run_time=2.0)
        self.clear_all()
