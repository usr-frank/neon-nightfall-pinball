#!/bin/sh
# Encodes the music skill's final loop renders into public/music/*.m4a (AAC-LC, Apple AudioToolbox encoder).
# Each file = the loop + its first GUARD seconds again, so the content is periodic past the loop end: the game loops
# [LEAD, LEAD + loop length] (src/music.ts), which stays seamless whether or not a browser trims the AAC encoder delay.
# Usage (from the repo root): sh assets/tools/encode_music.sh   [needs ffmpeg with aac_at, e.g. Homebrew ffmpeg-full]
set -e
FF=${FFMPEG:-/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg}
GUARD=0.3
RATE=${RATE:-96k}
M=assets/music
OUT=public/music
mkdir -p "$OUT"
enc() { # source wav, output name
  "$FF" -v error -y -i "$1" -i "$1" -filter_complex "[1:a]atrim=end=$GUARD[h];[0:a][h]concat=n=2:v=0:a=1[o]" -map "[o]" \
    -c:a aac_at -b:a "$RATE" -movflags +faststart "$OUT/$2.m4a"
  echo "$OUT/$2.m4a $(wc -c < "$OUT/$2.m4a") bytes"
}
enc "$M/carrier-tone/final/loop.wav" attract
enc "$M/street-grid/final/layers/base.wav" table-base
enc "$M/street-grid/final/layers/zoo.wav" table-zoo
enc "$M/mainframe/final/loop.wav" zone
