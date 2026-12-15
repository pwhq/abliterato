#!/bin/bash
cd "$(dirname "$0")/../.."
DP=$(pgrep -f "abimg_cli.py serve --foreground"); L=bench/netcheck/daemon; : > $L.lsof; : > $L.nettop; rm -f $L.stop
( n=0; while kill -0 $DP 2>/dev/null && [ ! -f $L.stop ]; do lsof -nP -a -i -p $DP 2>/dev/null | tail -n +2 >> $L.lsof; nettop -P -L 1 -p $DP -J bytes_in,bytes_out -x 2>/dev/null | tail -n +2 >> $L.nettop; n=$((n+1)); sleep 1; done; echo $n > $L.samples ) &
P="Photorealistic portrait of a young woman with curly auburn hair sitting by the window in a cozy Paris cafe, holding a cappuccino, soft natural morning light, shallow depth of field, 85mm lens, film grain"
run() { T0=$(python3 -c 'import time;print(time.time())'); bench/netcheck/monitor.sh bench/netcheck/client.log ./abimg "$P" "$@" 2>&1 | tr '\r' '\n' | grep -vE "it/s\]|^\s*$"; python3 -c "import time;print('wall', round(time.time()-$T0,1),'s')"; }
run -S 42 -o outputs/daemon-seed42.png
run -S 43 -o outputs/daemon-seed43.png
run -S 42 -u -o outputs/daemon-uc-seed42.png
run -S 44 -u 0.8 -o outputs/daemon-uc08-seed44.png
touch $L.stop; sleep 3; rm -f $L.stop
echo "daemon pid $DP samples: $(cat $L.samples); lsof inet lines: $(wc -l < $L.lsof); nettop rows: $(grep -c . $L.nettop)"; sort $L.nettop | uniq -c | head; cat bench/netcheck/client.log.summary
