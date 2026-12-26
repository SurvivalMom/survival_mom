#!/usr/bin/env bash
# Procedurally synthesizes every SFX cue this project needs, using only
# ffmpeg's lavfi filters -- no recorded or licensed audio, so there is
# nothing to clear rights on. Run from the project root:
#   bash scripts/generate-sfx.sh
#
# Reconstructed from this project's own earlier version after a shared
# branch's history was lost to a concurrent force-push; the exact
# original script wasn't preserved, but this reproduces the same six
# named outputs the rest of the project (script.ts's sfxCues) expects.

set -euo pipefail
cd "$(dirname "$0")/.."
OUT=public/audio
mkdir -p "$OUT"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# 1. Room tone: the whole clip, quiet brown noise, never fully silent.
ffmpeg -y -f lavfi -i "anoisesrc=color=brown:amplitude=0.05:duration=13" \
  -af "highpass=f=120,lowpass=f=4000,volume=0.5" \
  -ac 2 "$OUT/room-tone.wav"

# 2. Harsh pen scratch: brighter noise, bandpassed to a scratchy range,
#    rhythmically modulated with tremolo to read as repeated short strokes.
ffmpeg -y -f lavfi -i "anoisesrc=color=white:amplitude=0.4:duration=2.5" \
  -af "bandpass=f=3500:width_type=h:w=3000,tremolo=f=9:d=0.8,volume=0.6" \
  -ac 2 "$OUT/pen-scratch-harsh.wav"

# 3. Soft pen trace: quieter, narrower band, slower tremolo -- reads as a
#    gentle retrace rather than active writing.
ffmpeg -y -f lavfi -i "anoisesrc=color=pink:amplitude=0.15:duration=2.0" \
  -af "bandpass=f=2500:width_type=h:w=1800,tremolo=f=4:d=0.5,volume=0.35" \
  -ac 2 "$OUT/pen-trace-soft.wav"

# 4. Pen set-down: a short percussive knock -- a low sine "thud" mixed
#    with a brief burst of filtered noise for the transient click, then
#    enveloped with a fast attack/decay.
ffmpeg -y -f lavfi -i "sine=frequency=180:duration=0.18" \
  -af "afade=t=in:d=0.005,afade=t=out:st=0.05:d=0.13,volume=0.5" \
  "$TMP/thud.wav"
ffmpeg -y -f lavfi -i "anoisesrc=color=white:amplitude=0.6:duration=0.05" \
  -af "highpass=f=2000,afade=t=in:d=0.002,afade=t=out:st=0.02:d=0.03,volume=0.4" \
  "$TMP/click.wav"
ffmpeg -y -i "$TMP/thud.wav" -i "$TMP/click.wav" \
  -filter_complex "amix=inputs=2:duration=longest" \
  -ac 2 "$OUT/pen-setdown.wav"

# 5. Sleeve rub: short, soft filtered noise burst, reading as fabric
#    brushing the desk edge once as the hand withdraws.
ffmpeg -y -f lavfi -i "anoisesrc=color=pink:amplitude=0.25:duration=0.6" \
  -af "bandpass=f=1200:width_type=h:w=1500,afade=t=in:d=0.05,afade=t=out:st=0.4:d=0.2,volume=0.4" \
  -ac 2 "$OUT/sleeve-rub.wav"

# 6. Low realization tone: a very quiet sustained low sine, barely
#    perceptible, under the Scene B realization line.
ffmpeg -y -f lavfi -i "sine=frequency=80:duration=2.5" \
  -af "afade=t=in:d=0.5,afade=t=out:st=2.0:d=0.5,volume=0.12" \
  -ac 2 "$OUT/low-realization-tone.wav"

echo "Generated 6 SFX files in $OUT:"
ls -la "$OUT"
