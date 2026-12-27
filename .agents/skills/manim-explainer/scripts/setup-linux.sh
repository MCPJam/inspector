#!/bin/bash
# setup-linux.sh    install everything the kit needs on Ubuntu 24.04, such as a Claude Code cloud environment.
# Safe to run again: finished steps are skipped. --no-voice leaves out the narrator and the transcriber.
# Without --no-voice it needs huggingface.co and *.hf.co, which cloud environments block until you allow them.
set -euo pipefail
MANIM=fafa083a4fb274bba9cabde0b6e2f50ba6da0622
ZONOS=9d9dfaae33f8b8303f22966e7b047fb976f261b2
WHISPER=v1.8.2
VENV=$HOME/.cache/manimgl-venv; Z=$HOME/.cache/zonos3; M=$HOME/.cache/hyperframes/whisper/models
ROOT=; [[ $(id -u) == 0 ]] || ROOT=sudo
LOG=$(mktemp -d); export DEBIAN_FRONTEND=noninteractive

get() { [[ -s $2 ]] || { mkdir -p "$(dirname "$2")"; curl -fsSL --retry 3 -o "$2.part" "$1" && mv "$2.part" "$2"; }; }

$ROOT apt-get update -qq
# manim draws through Vulkan. mesa-vulkan-drivers has a software driver, so no GPU or display is needed.
$ROOT apt-get install -y -qq --no-install-recommends ca-certificates curl git zsh ffmpeg fontconfig fonts-inter cmake g++ make \
  pkg-config python3-dev libpango1.0-dev libcairo2-dev libvulkan1 mesa-vulkan-drivers libgl1 libegl1 libsndfile1 >/dev/null
command -v uv >/dev/null || { curl -fsSL https://astral.sh/uv/install.sh | sh; export PATH="$HOME/.local/bin:$PATH"; }

fonts() {
  get "https://raw.githubusercontent.com/google/fonts/main/ofl/geistmono/GeistMono%5Bwght%5D.ttf" "$HOME/.local/share/fonts/GeistMono.ttf"
  fc-cache -f
}
manim() {
  "$VENV/bin/python" -c "import manimlib, av, soundfile" 2>/dev/null && return
  uv venv -q --clear --python 3.11 "$VENV"
  uv pip install -q --python "$VENV/bin/python" av soundfile numpy "git+https://github.com/3b1b/manim.git@$MANIM"
}
whisper() {
  command -v whisper-cli >/dev/null && return
  local d; d=$(mktemp -d)
  git clone -q --depth 1 -b $WHISPER https://github.com/ggml-org/whisper.cpp "$d"
  cmake -S "$d" -B "$d/build" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF
  cmake --build "$d/build" -j"$(nproc)" --target whisper-cli
  $ROOT install "$d/build/bin/whisper-cli" /usr/local/bin/; rm -rf "$d"
}
whisper_model() { get https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin "$M/ggml-small.en.bin"; }
zonos() {
  local r=$Z/repo s=$Z/repo/servers/ggml
  if [[ ! -x $s/build/zonos3-server ]]; then
    command -v cargo >/dev/null || { curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal; . "$HOME/.cargo/env"; }
    [[ -d $r/.git ]] || git init -q "$r"
    git -C "$r" fetch -q --depth 1 https://github.com/Zyphra/ZONOS3-Mini.git $ZONOS && git -C "$r" checkout -q FETCH_HEAD
    git -C "$r" submodule update -q --init --depth 1 servers/ggml/ggml third_party/zyphra-textnorm
    cmake -S "$s" -B "$s/build" -DCMAKE_BUILD_TYPE=Release
    cmake --build "$s/build" -j"$(nproc)" --target zonos3-server
  fi
  cat > "$Z/serve.sh" <<'SERVE'
#!/bin/bash
# ZONOS3-Mini on the CPU. voice.py passes --port.
cd "$(dirname "$(readlink -f "$0")")/repo" && exec servers/ggml/build/zonos3-server servers/ggml/gguf/backbone-ptq.gguf --host 127.0.0.1 --port 1919 --tts-default-voices-dir assets/default_voices "$@"
SERVE
  chmod +x "$Z/serve.sh"
}
zonos_model() {
  local f; for f in backbone-ptq zac-keep2 spk-encoder; do
    get "https://huggingface.co/Zyphra/ZONOS3-Mini/resolve/main/gguf/$f.gguf" "$Z/models/$f.gguf"
  done
}

# Side by side, because a cloud environment is only cached when its setup takes under about five minutes.
steps=(fonts manim); [[ ${1:-} == --no-voice ]] || steps+=(whisper whisper_model zonos zonos_model)
declare -A pid; for s in "${steps[@]}"; do (set -e; "$s") >"$LOG/$s" 2>&1 & pid[$s]=$!; done
bad=0; for s in "${steps[@]}"; do
  if wait "${pid[$s]}"; then echo "ok      $s (${SECONDS}s)"; else bad=1; echo "FAILED  $s"; tail -15 "$LOG/$s"; fi
done
[[ -d $Z/models && -d $Z/repo/servers/ggml ]] && mkdir -p "$Z/repo/servers/ggml/gguf" && ln -sf "$Z"/models/*.gguf "$Z/repo/servers/ggml/gguf/"
exit $bad
