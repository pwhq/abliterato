#!/bin/bash
cd "$(dirname "$0")/.."
P="Photorealistic portrait of a young woman with curly auburn hair sitting by the window in a cozy Paris cafe, holding a cappuccino, soft natural morning light, shallow depth of field, 85mm lens, film grain"
sleep 50
[ -f bench/uc0.6_s42.png ] || ./abimg "$P" -S 42 -u 0.6 -o bench/uc0.6_s42.png
./abimg "$P" -S 44 -u 0.6 -o bench/uc0.6_s44.png
./abimg "$P" -S 44 -o bench/def_s44.png
echo UC_DONE
