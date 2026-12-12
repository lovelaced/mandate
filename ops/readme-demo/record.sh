#!/usr/bin/env bash
# Retakes the README's visuals from the running product:
#
#   assets/screenshots/agent-run-and-revoke.gif     the terminal demo
#   assets/screenshots/audit-record-light.png       the studio's Audit page on
#   assets/screenshots/audit-record-dark.png        the record that demo left
#
# Needs: vhs, tmux, ffmpeg, pngquant, Google Chrome (or CHROME=/path/to/chromium),
# a finished `npm run build`, and, in another terminal, a fresh `npm run local`
# whose mandate #1 has not been used yet.
#
# What it does to your machine: revokes mandate #1 on that local chain,
# overwrites studio/public/record/, writes /tmp/mandate-local-wal and removes it
# at the end, runs tmux on a private socket, starts and stops a studio dev
# server on port 5183, and runs Chrome headless with a throwaway profile.
# It touches no public network.
set -euo pipefail
cd "$(dirname "$0")/../.."

for tool in vhs tmux ffmpeg pngquant node; do
  command -v "$tool" >/dev/null || { echo "record.sh: $tool is not installed" >&2; exit 1; }
done
[ -f ops/local.env ] || { echo "record.sh: no ops/local.env. Start \`npm run local\` first." >&2; exit 1; }
[ ! -e /tmp/mandate-local-wal ] || { echo "record.sh: /tmp/mandate-local-wal already exists. Move it away; the demo needs a new one." >&2; exit 1; }
source ops/local.env
node daemon/dist/src/index.js status --mandate 1 --hub "$MANDATE_HUB" --ws "$MANDATE_WS" --dev-seal | grep -q "is live:" \
  || { echo "record.sh: mandate #1 is not live. Restart \`npm run local\` for a new one." >&2; exit 1; }

OUT=assets/screenshots
WORK=$(mktemp -d)
STUDIO_PID=""
cleanup() {
  [ -z "$STUDIO_PID" ] || kill "$STUDIO_PID" 2>/dev/null || true
  tmux -L mandate-demo kill-server 2>/dev/null || true
  rm -rf "$WORK" /tmp/mandate-local-wal
}
trap cleanup EXIT

# 1. The terminal demo, recorded in real time.
vhs ops/readme-demo/demo.tape -o "$WORK/raw.mp4"

# 2. Shorten the waits. Any stretch where nothing changes for more than 1.5 s
#    (a block being built) is cut down to 1.2 s. Nothing else is removed.
CUTS=$(ffmpeg -hide_banner -i "$WORK/raw.mp4" -vf "freezedetect=n=0.003:d=1.5" -map 0:v -f null - 2>&1 \
  | awk '/freeze_start/ {s=$NF} /freeze_end/ {printf "%sbetween(t,%.3f,%.3f)", sep, s+1.2, $NF; sep="+"}')
ffmpeg -hide_banner -loglevel error -y -i "$WORK/raw.mp4" \
  -vf "select='not(${CUTS:-0})',setpts=N/FRAME_RATE/TB,fps=12,scale=900:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=48:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle" \
  "$OUT/agent-run-and-revoke.gif"

# 3. The studio's Audit page, on the record the demo just wrote.
npm run dev -w @mandate/studio -- --port 5183 --strictPort >"$WORK/studio.log" 2>&1 &
STUDIO_PID=$!
for _ in $(seq 1 50); do nc -z localhost 5183 2>/dev/null && break; sleep 0.2; done
node ops/readme-demo/capture-studio.mjs http://localhost:5183/ "$OUT"
pngquant --force --skip-if-larger --quality 80-98 --ext .png "$OUT"/audit-record-light.png "$OUT"/audit-record-dark.png || true

ls -l "$OUT"/agent-run-and-revoke.gif "$OUT"/audit-record-light.png "$OUT"/audit-record-dark.png
