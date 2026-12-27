---
name: manim-explainer
description: Make a narrated, animated explainer video with 3Blue1Brown's manim (3b1b/manim), from a topic, repo, spec, paper or doc, and deliver an MP4 with subtitles. Use whenever someone asks to explain something with manim or 3b1b, wants a "3Blue1Brown-style" or animated explanation, or says "make a video explaining X", "turn this spec or repo into a video", "do another one of those videos". Also use to edit, re-voice or re-render a video made this way. For launch films, screen demos, captions or HTML-rendered video, use hyperframes instead.
---

# Manim explainer

Turn a topic into a short narrated video, usually two to four minutes. The voice carries the argument and each picture proves the sentence being spoken. The kit times animations to spoken words, so the two stay together when either one changes.

Written for any coding agent. Where a step says to look at an image, open the file.

## Set up

```bash
scripts/new.sh --check       # what this machine is missing, with the fix
scripts/new.sh <folder>      # copies the kit to <folder>/source
```

Both paths are inside this skill's folder.

On Linux, including Claude Code cloud sessions, `bash scripts/setup-linux.sh` installs everything. Run it in the background if the check fails, because it can take several minutes. If it can't reach `huggingface.co`, run it with `--no-voice`, make a silent draft, and tell the user to allow `huggingface.co` and `*.hf.co` in the environment's network settings. Cloud machines have no GPU: rendering and voicing are slower than on a Mac, so run those in the background too.

The video is named after `<folder>`. Use a folder the user can open, such as `reports/explainers/<topic>`. Work in `<folder>/source`, and run Python with `~/.cache/manimgl-venv/bin/python`.

| File | What it is |
|---|---|
| `lines.py` | The script and the narrator. You write this. |
| `p1.py`, `p2.py`, … | One scene class per part (`P1`, `P2`, …). You write these. Parts render in parallel, so split the video into parts of similar length: three to five for a few minutes, one or two for under a minute. |
| `kit.py` | Text, code blocks, boxes, checks, cursor, and the scene base `S`. |
| `hostui.py` | Optional props: a chat window, app pages, a server box, small 3D parts. |
| `voice.py`, `draft.sh`, `render.sh`, `check.py` | The four commands, in that order. |

Read `kit.py` before writing scenes; it is short. For scenes that work, read `references/mcp-apps-example/` in this skill: the full source of a finished 3 min 18 s video. Copy its techniques, not its look, unless the topic also happens in a chat window.

## 1. Get the facts

Read the primary source at its current version and note the version and date. Write down each claim the video will make with the file and line that supports it. Someone will repeat what the video says, so an error in it travels. Watch for:

- **Draft or released.** Say which, on screen or aloud.
- **Counts and tables.** Compute them from the source, and put an `assert` in the scene so the picture can't disagree with the narration.
- **"X doesn't support Y."** A search that found nothing is weak evidence. Check that the search itself ran, then say only what the source says.

## 2. Write the script

Put it in `lines.py`, one entry for each picture, one or two sentences each.

- Open with what the thing is, for someone who has never seen it. Then the problem, then the idea, then what to do about it.
- Use short spoken sentences and common words. Introduce a term by showing the thing first, then naming it.
- Use one running example all the way through. In the MCP Apps video everything happens to the same parts library.
- Cut anything that has no picture.
- Plan on 3 words a second, plus about 1.3 seconds a line for pauses and fades. Three minutes is about 450 words; one minute is about 140.
- Write what should be said: "seventeen", "at sign". The text is also the subtitle.
- If you simulate or simplify something, say so on screen, and mention any assumption that changes the result.

Put a `|` before each word an animation should land on:

```python
"b2": "Now the host can put the app in its own menu. |You click, |the host calls the tool, |and the page opens.",
```

## 3. Storyboard and draft

Decide the picture for every line before coding. Prefer an object doing the thing over a label saying it. For a change, show before and after side by side, doing the same action. Give each colour one meaning and keep it.

```python
with self.say("b2") as q:                       # q[0] is 0, q[1] is "You", q[2] is "the host"
    self.play(FadeIn(menu), run_time=.5)
    self.until(q[1]); self.click(cur, menu.get_right(), TEAL)
    self.until(q[2]); self.play(pulse(host.get_right(), server.get_left()), run_time=.6)
self.clear_all()
```

`./draft.sh 1 2` renders quick drafts and a contact sheet for each part (one frame every 1.5 s, or `STEP=.5 ./draft.sh 1` for a closer look). The first run can take a minute or two while manim starts; later ones take seconds. It works before there is a voice, using estimated timing, so fix the pictures first. Look at every sheet. Fix text that is small, clipped, overlapping or covered by the cursor, empty screens, labels that don't match the object beside them, and stretches of several seconds where nothing moves. `!! late by` means the animations run past a cue: shorten them or start earlier.

## 4. Voice

```bash
~/.cache/manimgl-venv/bin/python voice.py          # new and changed lines only
~/.cache/manimgl-venv/bin/python voice.py b2       # new takes of one line
~/.cache/manimgl-venv/bin/python voice.py --voices # other narrators; set VOICE in lines.py
```

It starts its own voice server on a free port and stops it afterwards. Leave any other server on port 1919 alone, because another session may be using it. Look at each line marked `CHECK`. If the transcript only spells a name differently, or hears a word that sounds the same ("wait" and "weight"), move on; if a word is wrong, re-voice it or reword it. Then draft again, because the real timing differs from the estimate.

## 5. Render and check

```bash
./render.sh                                        # all parts at 1080p60, then the finished video
./render.sh 3                                      # one part again after a fix
~/.cache/manimgl-venv/bin/python check.py          # listens to and looks at the finished file
```

Open every `check/stills-*.png`; each still is the finished picture of one line, in order. Compare them with your list of claims. The transcript check proves the words are right and in place. It can't tell you whether the voice sounds good, so say that you haven't judged it by ear.

## 6. Deliver

Send the MP4, with the `.srt` beside it. In the message, give the length, a short written version of the explanation, the versions it covers, and anything still in draft or unconfirmed. Keep `source/`, so the next edit is one command. Delete `sheet*.png`, `*log*` and `check/`. `takes/` holds the spare recordings (tens of MB): keep it while edits are likely, because without it every line is voiced again.

Don't publish the video anywhere unless asked.

## Manim traps

- This is `manimgl` (3b1b), not Manim Community. Its API differs, so check names against `~/.cache/manimgl-venv/lib/python3.11/site-packages/manimlib`.
- The setup does not install LaTeX: use `Text` (`sans`, `mono`), not `Tex`.
- `FadeIn(m, scale=x)` starts at 1/x size. Use 1.6 to grow in, not .6.
- Some glyphs, such as Inter's "x", carry a stray point that throws off centring. `cap()` works from the letters' baseline instead, so labels given the same y line up.
- `set_opacity` on a group also reveals its invisible shapes. To dim a group, fade in `veil(group)`.
- A 3D `Part` changes shape as it turns. Finish its `FadeIn` before starting a `Turn`, and call `.pose()` after moving it.
