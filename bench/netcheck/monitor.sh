#!/bin/bash
# monitor.sh LOG CMD... : run CMD, sample its whole process tree's internet sockets every 0.5 s.
LOG=$1; shift
"$@" & P=$!
: > "$LOG"; n=0
while kill -0 $P 2>/dev/null; do
  PIDS=$(pgrep -P $P | tr '\n' ','; echo $P)
  for q in $(pgrep -P $P) $P; do PIDS="$PIDS,$(pgrep -P $q | tr '\n' ',')"; done
  PIDS=$(echo "$PIDS" | tr ',' '\n' | grep -E '^[0-9]+$' | sort -u | paste -sd, -)
  out=$(lsof -nP -a -i -p "$PIDS" 2>/dev/null | tail -n +2)
  [ -n "$out" ] && echo "$(date +%T) $out" >> "$LOG"
  n=$((n+1)); sleep 0.5
done
wait $P; rc=$?
echo "samples=$n inet_socket_lines=$(wc -l < "$LOG" | tr -d ' ') exit=$rc pids=$PIDS" >> "$LOG.summary"
