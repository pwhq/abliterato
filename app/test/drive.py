"""Headless driver for the dev app (ABIMG_DEMO=1 ABIMG_HEADLESS=1): runs JS in the page, captures via capturePage. No visible windows."""
import os, subprocess, time, json, uuid
APP = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOTS = os.path.join(APP, 'shots')

def launch(env_extra, log='electron.log'):
    os.makedirs(SHOTS, exist_ok=True)
    for f in ('winid', 'out.txt', 'cmd.js'):
        try: os.remove(os.path.join(SHOTS, f))
        except FileNotFoundError: pass
    env = dict(os.environ, ABIMG_HEADLESS='1', ABIMG_DEMO='1', ABIMG_SHOTS=SHOTS, **env_extra)
    # APP_BIN=dist/Abliterato.app/Contents/MacOS/Abliterato drives the packaged app (still hidden)
    cmd = [os.path.join(APP, os.environ['APP_BIN'])] if os.environ.get('APP_BIN') else [os.path.join(APP, 'node_modules/.bin/electron'), '.']
    p = subprocess.Popen(cmd, cwd=APP, env=env,
                         stdout=open(os.path.join(SHOTS, log), 'w'), stderr=subprocess.STDOUT)
    for _ in range(100):
        if os.path.exists(os.path.join(SHOTS, 'winid')): break
        time.sleep(0.2)
    else: raise SystemExit('app did not start')
    time.sleep(1.0)
    return p

def _send(code, timeout=20):
    out = os.path.join(SHOTS, 'out.txt')
    try: os.remove(out)
    except FileNotFoundError: pass
    open(os.path.join(SHOTS, 'cmd.js'), 'w').write(code)
    t = time.time()
    while time.time() - t < timeout:
        if os.path.exists(out):
            time.sleep(0.05); return open(out).read()
        time.sleep(0.1)
    raise TimeoutError(code[:80])

def js(body):
    """body is an async function body; return value is JSON-encoded."""
    r = _send(f"/*{uuid.uuid4().hex}*/ (async () => {{ const $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)]; const v = await (async () => {{ {body} }})(); return JSON.stringify(v ?? null); }})()")
    if r.startswith('ERR '): raise RuntimeError(r)
    return json.loads(r)

def capture(name):
    return _send(f"//capture {name} {uuid.uuid4().hex}")

def quit(p, timeout=15):
    try: js("setTimeout(() => window.close(), 50); return 1")
    except Exception: pass
    try: p.wait(timeout)
    except subprocess.TimeoutExpired: p.terminate(); p.wait(5)
