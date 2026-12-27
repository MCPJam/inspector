#!/bin/zsh
# ./draft.sh 1 2    quick low-res drafts of those parts (all parts if none given), with contact sheets sheet<n>-*.png
# STEP=.5 ./draft.sh 1    one frame every half second instead of every 1.5 s. The last tile is always the last frame.
cd ${0:A:h}; export PYTHONPATH=$PWD; a=($@); (( $#a )) || a=(${${(f)"$(ls p<->.py)"}//[^0-9]/})
for n in $a; do ( rm -f videos/P$n.mp4 sheet$n-*.png(N); TMPDIR=$(mktemp -d) ${MANIMGL:-$HOME/.cache/manimgl-venv/bin/manimgl} p$n.py P$n -w -l --fps 15 > log$n.txt 2>&1
  grep -E '!!|Error|line [0-9]+, in' log$n.txt | tail -12
  if [[ -f videos/P$n.mp4 ]]; then t=$(mktemp -d); ffmpeg -y -loglevel error -i videos/P$n.mp4 -vf "fps=1/${STEP:-1.5},scale=480:-1" $t/%04d.png
    ffmpeg -y -loglevel error -sseof -0.8 -i videos/P$n.mp4 -frames:v 1 -vf scale=480:-1 $t/$(printf %04d $(( $(ls $t | wc -l) + 1 ))).png
    ffmpeg -y -loglevel error -i $t/%04d.png -vf "tile=4x5:padding=6" sheet$n-%d.png; rm -r $t; else echo "P$n failed: see log$n.txt"; fi ) & done; wait
ls sheet*.png(N)
