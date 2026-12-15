#!/bin/bash
cd "$(dirname "$0")/../.."
./abimg serve; sleep 2
DP=$(pgrep -f "abimg_cli.py serve --foreground"); L=bench/netcheck/edit-daemon; : > $L.lsof; : > $L.nettop; rm -f $L.stop $L.samples bench/netcheck/edit-client.log.summary
( n=0; while kill -0 $DP 2>/dev/null && [ ! -f $L.stop ]; do lsof -nP -a -i -p $DP 2>/dev/null | tail -n +2 >> $L.lsof; nettop -P -L 1 -p $DP -J bytes_in,bytes_out -x 2>/dev/null | tail -n +2 >> $L.nettop; n=$((n+1)); sleep 1; done; echo $n > $L.samples ) &
run() { T0=$(python3 -c 'import time;print(time.time())'); bench/netcheck/monitor.sh bench/netcheck/edit-client.log ./abimg "$@" 2>&1 | tr '\r' '\n' | grep -vE "it/s\]|^\s*$|LoRA|✅|⚠️|📦|🔧|Baking"; python3 -c "import time;print('wall', round(time.time()-$T0,1),'s')"; }
run edit outputs/fast-new-seed42.png "Change the background to a snowy Paris street at night with warm cafe lights. Keep the woman, her pose, sweater and the cappuccino unchanged." -S 7 -o outputs/edit-night.png
run edit outputs/fast-new-seed42.png "Add round tortoiseshell glasses to the woman. Keep her face, hair, pose, clothing and the cafe background unchanged." -S 7 -o outputs/edit-glasses-daemon.png
run edit outputs/fast-new-seed42.png outputs/daemon-seed43.png "The woman from image 1 wearing the cardigan with embroidered trim from image 2, same pose, same cafe and lighting as image 1." -S 7 -o outputs/edit-multiref.png
touch $L.stop; sleep 3; rm -f $L.stop
echo "daemon pid $DP samples: $(cat $L.samples); lsof inet lines: $(wc -l < $L.lsof); nettop flow rows: $(grep -c . $L.nettop)"; cat bench/netcheck/edit-client.log.summary
