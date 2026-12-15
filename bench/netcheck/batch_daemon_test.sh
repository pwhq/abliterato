#!/bin/bash
cd "$(dirname "$0")/../.."
./abimg serve; sleep 2
DP=$(pgrep -f "abimg_cli.py serve --foreground"); L=bench/netcheck/batch-daemon; : > $L.lsof; : > $L.nettop; rm -f $L.stop $L.samples bench/netcheck/batch-client.log.summary
( n=0; while kill -0 $DP 2>/dev/null && [ ! -f $L.stop ]; do lsof -nP -a -i -p $DP 2>/dev/null | tail -n +2 >> $L.lsof; nettop -P -L 1 -p $DP -J bytes_in,bytes_out -x 2>/dev/null | tail -n +2 >> $L.nettop; n=$((n+1)); sleep 1; done; echo $n > $L.samples ) &
run() { T0=$(python3 -c 'import time;print(time.time())'); bench/netcheck/monitor.sh bench/netcheck/batch-client.log ./abimg "$@" 2>&1 | tr '\r' '\n' | grep -vE "it/s\]|^\s*$|LoRA|✅|⚠️|📦|🔧|Baking"; python3 -c "import time;print('wall', round(time.time()-$T0,1),'s')"; }
run "a red fox in fresh snow, golden hour, photo" --size 512x512 -S 3
run edit bench/batch-test2 "add round tortoiseshell glasses, keep everything else unchanged" -S 42 --batch 2
./abimg stop
touch $L.stop; sleep 3; rm -f $L.stop
echo "daemon pid $DP samples: $(cat $L.samples); lsof inet lines: $(wc -l < $L.lsof); nettop flow rows: $(grep -c . $L.nettop)"; cat bench/netcheck/batch-client.log.summary
