#!/bin/bash
# app_netcheck.sh SECONDS OUTPREFIX : every 0.5 s, list internet sockets (lsof -i) and nettop flows of the abimg app
# (Electron main + all helpers + crashpad; the dev electron or the packaged Abliterato.app) and everything it spawned (abimg CLI, python).
T=$1; O=$2; : > "$O.lsof"; : > "$O.nettop"; n=0; allp=""
end=$(( $(date +%s) + T ))
tree() { local p; for p in "$@"; do echo $p; tree $(pgrep -P $p); done; }
while [ $(date +%s) -lt $end ]; do
  # the app's main process (dev electron or the packaged bundle), but not the test runner / one-off scripts that run on
  # the same Electron binary (`electron --test`, `electron -e`), plus the engine daemon
  roots="$(for p in $(pgrep -f "abliterato/app/node_modules/electron/dist|Abliterato.app/Contents/MacOS/Abliterato"); do ps -o args= -p $p | grep -qE " --test| -e " || echo $p; done | tr "\n" " ") $(pgrep -f "abimg_cli.py serve" | tr "\n" " ")"
  P=$(tree $roots | sort -u | paste -sd, -)
  [ -z "$P" ] && { sleep 0.5; continue; }
  allp="$allp,$P"
  out=$(lsof -nP -a -i -p "$P" 2>/dev/null | tail -n +2); [ -n "$out" ] && echo "$(date +%T) $out" >> "$O.lsof"
  if [ $((n % 4)) -eq 0 ]; then
    for p in ${P//,/ }; do nettop -L 1 -P -n -x -p $p 2>/dev/null | tail -n +2 | grep -v '^$' | sed "s/^/$(date +%T) /" >> "$O.nettop"; done
  fi
  n=$((n+1)); sleep 0.5
done
pids=$(echo "$allp" | tr ',' '\n' | grep -E '^[0-9]+$' | sort -un | paste -sd, -)
echo "samples=$n lsof_inet_lines=$(wc -l < "$O.lsof" | tr -d ' ') nettop_rows=$(wc -l < "$O.nettop" | tr -d ' ') pids=$pids" | tee "$O.summary"
