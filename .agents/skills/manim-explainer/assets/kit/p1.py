from kit import *            # or: from hostui import *   for the chat window, app pages and 3D parts
class P1(S):
    def construct(self): self.first()
    def first(self):
        t = cap(sans("Replace this scene", 48), 0, 1)
        with self.say("a1") as q:
            self.play(FadeIn(t), run_time=.5)
            self.until(q[1]); m = check(.5).move_to([0, -.4, 0]); self.play(ShowCreation(m), run_time=.4)
            self.until(q[2]); self.play(m.animate.set_color(GOLD), run_time=.4)
        self.clear_all()
