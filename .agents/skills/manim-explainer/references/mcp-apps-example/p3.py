from hostui import *
# docs/spec.md "Platform Support" in openai/mcp-extensions 8ffe0f6 (2026-12-15): Y supported, * supported with limits, - not supported
TABLE = [("Tab label", "YY--"), ("Global entry point", "YYYY"), ("Thread entry point", "YYYY"), ("Deep link entry point", "*---"), ("File entry point", "Y---"),
 ("File resources", "Y---"), ("Structured settings", "YYYY"), ("Sandbox permissions", "Y---"), ("Display modes", "YYYY"), ("Occluding rects", "YY--"),
 ("Model context", "YY**"), ("WebMCP", "Y---"), ("Message sending", "YY**"), ("Annotations", "Y---"), ("File opening", "Y---"), ("Composer mentions", "YY**"), ("Extended forms", "Y*--")]
assert [sum(r[1][i] != "-" for r in TABLE) for i in range(4)] == [17, 10, 7, 7]
class P3(S):
    def construct(self): self.origin(); self.tour(); self.table()
    def origin(self):
        yl = 2.55; ln = Line([-5.6, yl, 0], [5.6, yl, 0], stroke_color=DIM, stroke_width=4)
        d1, d2 = Dot([-3.7, yl, 0], radius=.13, fill_color=GOLD), Dot([3.6, yl, 0], radius=.13, fill_color=TEAL)
        t1 = VGroup(cap(sans("OpenAI MCP Extensions", 28, GOLD), -3.7, yl + .77), sans("September 28", 22, MUTE).move_to([-3.7, yl + .35, 0]))
        t2 = VGroup(cap(sans("MCP Apps draft", 28, TEAL), 3.6, yl + .77), sans("December 16", 22, MUTE).move_to([3.6, yl + .35, 0]))
        def js(x, key, c): return code(['"_meta": {', (f'  "{key}": {{', {f'"{key}"': c}), '    "entrypoints": [', '      { "type": "global" }', '    ]', '  }', '}'], 27, x, 1.35)
        J1, J2 = js(-6.0, "openai/ui", GOLD), js(1.3, "ui", TEAL)
        Y = (1.25, .55, -.15); rt = VGroup(*(cap(sans(t, 34), 2.1, y, LEFT) for t, y in zip(("Entry points", "Display modes", "View state"), Y)))
        lt = VGroup(*(cap(sans(t, 34, GOLD), -5.2, y, LEFT) for t, y in zip(("Entry points", "Display modes"), Y)))
        with self.say("e1", gap=.5) as q:
            self.play(FadeIn(d2), FadeIn(t2), ShowCreation(ln), LaggedStart(*(FadeIn(m, shift=.15 * DOWN) for m in rt), lag_ratio=.25), run_time=1.4)
            self.until(q[1]); self.play(FadeIn(d1, scale=3), FadeIn(t1), run_time=.6)
            self.until(q[2] - .2); self.play(LaggedStart(*(FadeIn(m, shift=.15 * DOWN) for m in lt), lag_ratio=.35), run_time=.7)
            ar = VGroup(*(Arrow([-2.0, y, 0], [1.8, y, 0], stroke_color=GOLD, stroke_width=4, buff=0) for y in Y[:2])).set_color(GOLD); self.play(LaggedStartMap(ShowCreation, ar, lag_ratio=.35), rt[2].animate.set_opacity(.4), run_time=.8)
        with self.say("e2", gap=.6) as q:
            self.play(FadeOut(rt), FadeOut(lt), FadeOut(ar), run_time=.4); self.play(FadeIn(J1), run_time=.4)
            self.until(q[1] - .2); self.play(TransformFromCopy(J1, J2), run_time=1.2)
            self.until(q[2]); a, b = (SurroundingRectangle(VGroup(*J[2:5]), buff=.13).set_stroke(INK, 3) for J in (J1, J2)); self.play(ShowCreation(a), ShowCreation(b), run_time=.7)
            self.until(q[3]); k1, k2 = SurroundingRectangle(VGroup(*J1[1][:11]), buff=.1).set_stroke(GOLD, 4), SurroundingRectangle(VGroup(*J2[1][:4]), buff=.1).set_stroke(TEAL, 4)
            self.play(FadeOut(a), FadeOut(b), ShowCreation(k1), ShowCreation(k2), run_time=.7)
        self.clear_all()
    def tour(self):
        F = self.frame; H = Host(13.2, 7.3, side=2.7); p = H.p
        nut = item("Parts", 2.3, Part("nut", .3, .35, color=TEAL), INK).move_to(p(1.35, .6))
        conv = VGroup(item("Dial repair", 2.3, on=True, color=INK).move_to(p(1.35, 1.35)), item("Nut sizes", 2.3).move_to(p(1.35, 1.85)))
        sett = box(2.35, 1.5, "#1E2430", EDGE, .1, 1.5).move_to(p(1.35, 6.35)); sx, sy = sett.get_left()[0] + .2, sett.get_top()[1]
        def sw(y, on):
            t = box(.42, .24, TEAL if False else (GOLD if on else DIM), BG, .12, 0).move_to([sett.get_right()[0] - .4, y, 0]); k = Dot(t.get_center() + (.09 if on else -.09) * RIGHT, radius=.09, fill_color="#FFFFFF"); return VGroup(t, k)
        srow = VGroup(cap(sans("Parts settings", 15, MUTE), sx, sy - .27, LEFT), cap(sans("Metric units", 16), sx, sy - .68, LEFT), cap(sans("Show prices", 16), sx, sy - 1.12, LEFT)); s1, s2 = sw(sy - .68, True), sw(sy - 1.12, False)
        cx = 5.55                                        # middle of the chat column
        chip = VGroup(box(2.3, .62, BUB, EDGE, .1, 1.5), sans("dial.stl", 21)); cap(chip[1], .02, 0); chip.add(Part("dial", .4, .3, color=BRASS).shift(.82 * LEFT).pose()); chip.move_to(p(3.0, .75), aligned_edge=LEFT)
        link = VGroup(cap(sans("Full part page:", 18, MUTE), *p(3.0, 1.62)[:2], LEFT)); url = cap(sans("parts.example/keycap", 20, "#9DB8E8"), link.get_right()[0] + .15, p(0, 1.62)[1], LEFT); ul = Line(url.get_corner(DL), url.get_corner(DR), stroke_color="#9DB8E8", stroke_width=2).shift(.04 * DOWN); link.add(url, ul)
        comp = composer(5.1).move_to(p(cx, 6.75)); form = box(5.1, 2.35, "#1E2430", EDGE, .12, 1.5).move_to(p(cx, 3.35)); fx, fy = form.get_left()[0], form.get_top()[1]
        ftxt = cap(sans("Which part broke?", 19), fx + .25, fy - .32, LEFT); opts = VGroup()
        for i, (k, c, n) in enumerate((("dial", BRASS, "Dial"), ("nut", STEEL, "Nut"), ("key", SLATE, "Keycap"))):
            o = np.array([fx + .95 + 1.6 * i, fy - 1.35, 0]); opts.add(VGroup(box(1.42, 1.5, "#F2EEE2", "#DAD4C5", .1, 1).move_to(o), Part(k, .85, .5, color=c).move_to(o + .12 * UP).pose(), cap(sans(n, 16, PINK), o[0], o[1] - .57)))
        px, pw = 8.4, 4.6; pane = dashed(pw, 6.7).move_to(p(px + pw / 2, 3.65)); slots = [dashed(2.45, .76).move_to(chip), dashed(link.get_width() + .3, .5).move_to(link), dashed(5.25, .72).move_to(comp), dashed(5.25, 2.5).move_to(form), dashed(2.45, 1.6).move_to(sett)]
        std = VGroup(SurroundingRectangle(nut, buff=.05).set_stroke(TEAL, 4), pane.copy().set_stroke(TEAL, 3)); tags = VGroup(sans("standard", 24, TEAL).move_to(pane.get_center() + .25 * UP), sans("only in OpenAI's set", 24, GOLD).move_to(p(cx, 5.35)))
        with self.say("e3", gap=.6) as q:
            self.play(FadeIn(H), FadeIn(nut), FadeIn(conv), FadeIn(comp), run_time=.6); self.play(ShowCreation(std[0]), FadeIn(std[1]), FadeIn(tags[0]), run_time=.6)
            G = VGroup(*slots).set_stroke(GOLD, 3); self.play(FadeIn(tags[1]), LaggedStart(*(FadeIn(s, scale=1.15) for s in slots), lag_ratio=.3), run_time=1.6)
        def zoom(h, c, t=.9): return F.animate(run_time=t).set_height(h).move_to(c)
        # file viewer
        cur = cursor().move_to(p(6.6, 2.6), aligned_edge=UL); V = page(pw, 6.7, "dial.stl").move_to(pane); dp = Part("dial", 3.1, -.4, color=BRASS).move_to(V.get_center()).pose()
        with self.say("f1", gap=.7) as q:
            self.play(FadeIn(chip), FadeIn(link), *(FadeOut(s) for s in slots[2:]), FadeOut(tags), FadeOut(std), FadeIn(cur), zoom(6.2, p(8.3, 3.2)), run_time=.7); self.click(cur, chip.get_center() + .72 * RIGHT + .05 * UP, GOLD, .4)
            self.play(FadeIn(V, shift=.8 * LEFT), FadeIn(dp, shift=.8 * LEFT), run_time=.5); self.play(Turn(dp, .9), run_time=1.6)
        # mentions
        pop = box(5.1, 1.95, "#262D3A", GOLD, .12, 2.5).move_to(p(cx, 5.35)); rows = VGroup(); ox, oy = pop.get_left()[0], pop.get_top()[1]
        for i, (k, c, n) in enumerate((("dial", BRASS, "Dial"), ("dial", SLATE, "Dial, slate"), ("bolt", STEEL, "Dial screw"))):
            y = oy - .36 - .61 * i; rows.add(VGroup(Part(k, .44, .4, color=c).move_to([ox + .45, y, 0]).pose(), cap(sans(n, 20), ox + .9, y, LEFT)))
        tx = cap(sans("What fits @dial", 19, t2c={"@dial": GOLD}), comp.get_left()[0] + .28, comp.get_center()[1], LEFT)
        with self.say("f2", gap=.6) as q:
            self.play(zoom(4.0, p(cx, 5.35)), FadeOut(cur), FadeOut(VGroup(V, dp)), FadeOut(slots[0]), FadeOut(comp[1]), run_time=.6); self.play(ShowIncreasingSubsets(tx), run_time=.8)
            self.until(q[1]); self.play(FadeIn(pop, shift=.2 * UP), run_time=.3); self.play(LaggedStart(*(FadeIn(r, shift=.15 * UP) for r in rows), lag_ratio=.3), run_time=.8)
        # settings and forms
        with self.say("f3", gap=.6) as q:
            self.play(FadeOut(pop), FadeOut(rows), zoom(3.6, p(2.6, 5.9)), FadeIn(sett), FadeIn(srow), FadeIn(s1), FadeIn(s2), run_time=.8)
            self.until(1.9); on = sw(sy - 1.12, True); self.play(ReplacementTransform(s2, on), run_time=.35)
            self.until(q[1] - .3); self.play(zoom(4.2, p(cx, 3.35)), FadeIn(form), FadeIn(ftxt), FadeIn(opts), run_time=.8)
            sel = opts[0][0].copy().set_fill(opacity=0).set_stroke(GOLD, 6); self.play(ShowCreation(sel), Turn(opts[0][1], 1.9), run_time=1.0)
        # links
        K = page(pw, 6.7, "Keycap").move_to(pane); kp = Part("key", 2.7, -.3, color=SLATE).move_to(K.get_center()).pose(); cur = cursor().move_to(p(7.2, 2.5), aligned_edge=UL)
        with self.say("f4", gap=.7) as q:
            self.play(zoom(6.2, p(8.3, 3.2)), FadeIn(cur), run_time=.6); self.click(cur, url.get_corner(DR) + .12 * LEFT + .06 * UP, GOLD, .3)
            self.play(FadeIn(K, shift=.8 * LEFT), FadeIn(kp, shift=.8 * LEFT), run_time=.5); self.play(Turn(kp, .9), run_time=1.4)
        self.play(zoom(8, ORIGIN), *(FadeOut(m) for m in self.mobjects if m is not F), run_time=.7)
    def table(self):
        cols = ("Desktop", "Web", "iOS", "Android"); X = (1.2, 2.75, 4.1, 5.45); n = len(TABLE); y0, dy = 2.95, .355
        names = VGroup(*(cap(sans(r[0], 21, TEAL if r[0] in ("Global entry point", "Thread entry point", "Display modes", "WebMCP") else INK), -2.9, y0 - dy * i, LEFT) for i, r in enumerate(TABLE)))
        head = VGroup(*(cap(sans(c, 22, MUTE), x, y0 + .5) for c, x in zip(cols, X)))
        E_ = VGroup(*(Circle(radius=.105).set_stroke(DIM, 2).set_fill(opacity=0).move_to([x, y0 - dy * i, 0]) for i in range(n) for x in X))
        def fill(j):
            g = VGroup()
            for i, r in enumerate(TABLE):
                if r[1][j] == "Y": g.add(Dot([X[j], y0 - dy * i, 0], radius=.115, fill_color=GOLD))
                elif r[1][j] == "*": g.add(Sector(radius=.115, angle=PI, start_angle=PI / 2, arc_center=[X[j], y0 - dy * i, 0]).set_fill(GOLD, 1).set_stroke(width=0))
            return g
        D = [fill(j) for j in range(4)]; tot = [sans(str(t), 34, INK).move_to([X[j], y0 - dy * n - .2, 0]) for j, t in enumerate((17, 10, 7, 7))]
        key = VGroup();
        for y, m, t in ((-1.4, Dot(radius=.115, fill_color=GOLD), "supported"), (-1.85, Sector(radius=.115, angle=PI, start_angle=PI / 2).set_fill(GOLD, 1).set_stroke(width=0), "with limits"), (-2.3, None, "also in MCP Apps")):
            if m is not None: m.move_to([-6.2, y, 0]); key.add(m, cap(sans(t, 20, MUTE), -5.9, y, LEFT))
            else: key.add(cap(sans(t, 20, TEAL), -6.3, y, LEFT))
        ttl = VGroup(sans("OpenAI's 17", 34, GOLD), sans("features", 34, GOLD)).arrange(DOWN, buff=.12, aligned_edge=LEFT).move_to([-6.3, 2.5, 0], aligned_edge=LEFT)
        def go(j, t): return AnimationGroup(LaggedStart(*(FadeIn(d, scale=3) for d in D[j]), lag_ratio=.12), FadeIn(tot[j], time_span=(t * .6, t)), head[j].animate.set_color(INK), run_time=t)
        with self.say("g1", gap=1.2) as q:
            self.play(FadeIn(head), FadeIn(E_), LaggedStartMap(FadeIn, names, lag_ratio=.05), run_time=1.6)
            self.until(q[1]); self.play(FadeIn(ttl), FadeIn(key), run_time=.6)
            self.until(q[2]); self.play(go(0, 1.4)); self.until(q[3]); self.play(go(1, 1.0)); self.until(q[4]); self.play(go(2, .9), go(3, .9))
        self.clear_all()
