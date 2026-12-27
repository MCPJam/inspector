#!/bin/zsh
# new.sh <folder>     start a video in <folder>/source. The video is named after <folder>.
# new.sh --check      only check that this machine has what the kit needs
[[ $OSTYPE == darwin* ]] && linux= || linux=${0:A:h}/setup-linux.sh     # one script installs everything on Linux
S=${0:A:h:h}; V=$HOME/.cache/manimgl-venv; bad=0
need() { eval "$2" >/dev/null 2>&1 && echo "ok       $1" || { echo "MISSING  $1. ${linux:+Run: $linux. Or: }$3"; bad=1; }; }
need "manim"          "$V/bin/python -c 'import manimlib, av, soundfile'"  "Run: uv venv --python 3.11 $V && uv pip install --python $V/bin/python av soundfile numpy git+https://github.com/3b1b/manim.git"
need "ffmpeg"         "command -v ffmpeg"        "Run: brew install ffmpeg"
need "whisper-cli"    "command -v whisper-cli"   "Run: brew install whisper-cpp"
need "whisper model"  "[[ -f ${WHISPER_MODEL:-$HOME/.cache/hyperframes/whisper/models/ggml-small.en.bin} ]]" "Set WHISPER_MODEL to a ggml-small.en.bin"
need "ZONOS3 voice"   "[[ -x ${ZONOS_HOME:-$HOME/.cache/zonos3}/serve.sh ]]" "Set ZONOS_HOME, or draft without a voice"
fonts() { [[ -n $linux ]] && { fc-list | grep -q "$1"; return; }; mdfind -count "kMDItemFonts == '*$1*'c" | grep -qvx 0; }
need "fonts"          "fonts Inter && fonts 'Geist Mono'" "Install Inter and Geist Mono, or change MONO and SANS in kit.py"
[[ $1 == --check ]] && exit $bad
[[ -n $1 ]] || { echo "usage: new.sh <folder>"; exit 2; }
[[ -e $1/source ]] && { echo "$1/source already exists"; exit 1; }
mkdir -p $1/source && cp $S/assets/kit/* $1/source/ && echo "Ready: ${1:A}/source" && exit $bad
