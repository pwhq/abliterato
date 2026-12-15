import sys, json, time
sys.path.insert(0, str(__import__('pathlib').Path(__file__).resolve().parent.parent / "lib"))
import abimg_engine as E
PROMPT = "Photorealistic portrait of a young woman with curly auburn hair sitting by the window in a cozy Paris cafe, holding a cappuccino, soft natural morning light, shallow depth of field, 85mm lens, film grain"
configs = json.loads(sys.argv[1])
eng = E.Engine()
for c in configs:
    p = dict(E.PRESETS[c["preset"]])
    loras = [(l, c.get("scale", s)) for l, s in p["loras"]] + [(E.LORAS / l, s) for l, s in c.get("extra_loras", [])]
    E.reset_peak()
    lt = eng.load(c.get("q", 8), loras)
    w = c.get("w", 1024)
    gt = eng.generate(PROMPT, 42, w, w, c.get("steps", p["steps"]), p["scheduler"], c.get("g", p["guidance"]), " ",
                      E.ROOT / "bench" / f"{c['name']}.png", step_cache_ratio=c.get("cache"))
    r = dict(name=c["name"], load_s=round(lt, 1), gen_s=round(gt, 1), peak_gb=round(E.peak_gb(), 1))
    print("RESULT", json.dumps(r), flush=True)
