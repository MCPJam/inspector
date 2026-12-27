#!/bin/zsh
# ./render.sh       full-size render of every part, then build the video
# ./render.sh 3     re-render only part 3 at full size, then build
cd ${0:A:h}; export PYTHONPATH=$PWD; a=($@); (( $#a )) || a=(${${(f)"$(ls p<->.py)"}//[^0-9]/})
for n in $a; do rm -f videos/P$n.mp4; TMPDIR=$(mktemp -d) ${MANIMGL:-$HOME/.cache/manimgl-venv/bin/manimgl} p$n.py P$n -w --hd > log$n.txt 2>&1 & done; wait
for n in $a; do grep -HE '!!|Error' log$n.txt; done
python3 build.py
