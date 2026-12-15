"""Drive the PACKAGED app hidden (own profile, Finder-like env: minimal PATH, cwd /): stale-daemon restart,
then, in a chat, a generated picture and an edit of it. No windows."""
import json, os, shutil, subprocess, sys, time
sys.path.insert(0, os.path.dirname(__file__))
import drive
APP = drive.APP; ROOT = os.path.dirname(APP)
HOME = os.environ.get('ABIMG_HOME', ROOT)  # the runtime (venv + models); defaults to the checkout
TMP = os.path.join(HOME, '.tmp')
UD, OUT = (os.path.join(TMP, n) for n in ('verify-ud', 'verify-out'))
SOCK = os.path.join(HOME, '.abimg.sock')
for d in (UD, OUT): shutil.rmtree(d, ignore_errors=True); os.makedirs(d)
res = {}
def status():
    return subprocess.run([os.path.join(ROOT, 'abimg'), 'status'], capture_output=True, text=True, env=dict(os.environ, ABIMG_HOME=HOME)).stdout.strip()
assert not os.path.exists(SOCK), 'a daemon is already running'
fake = subprocess.Popen([sys.executable, os.path.join(APP, 'test', 'fake_old_daemon.py'), SOCK], stdout=open(os.path.join(TMP, 'fake.log'), 'w'))
time.sleep(0.5)
env = {k: os.environ[k] for k in ('HOME', 'USER', 'TMPDIR', 'LOGNAME') if k in os.environ}
env.update(PATH='/usr/bin:/bin:/usr/sbin:/sbin', ABIMG_HEADLESS='1', ABIMG_DEMO='1', ABIMG_USERDATA=UD, ABIMG_OUTPUTS=OUT, ABIMG_HOME=HOME, ABIMG_SHOTS=drive.SHOTS)
for f in ('winid', 'out.txt', 'cmd.js'):
    try: os.remove(os.path.join(drive.SHOTS, f))
    except FileNotFoundError: pass
os.makedirs(drive.SHOTS, exist_ok=True)
p = subprocess.Popen([os.path.join(APP, 'dist/Abliterato.app/Contents/MacOS/Abliterato')], cwd='/', env=env,
                     stdout=open(os.path.join(TMP, 'verify-app.log'), 'w'), stderr=subprocess.STDOUT)
try:
    for _ in range(150):
        if os.path.exists(os.path.join(drive.SHOTS, 'winid')): break
        time.sleep(0.2)
    else: raise SystemExit('packaged app did not start')
    for _ in range(100):
        if fake.poll() is not None and 'code ' in status() and 'stale' not in status(): break
        time.sleep(0.3)
    res['fake_old_daemon_stopped'] = fake.poll() is not None
    res['daemon_after_start'] = status()
    js = drive.js
    js("await new Promise(r => setTimeout(r, 800)); return 1")

    def run(prompt, label, timeout=900):
        """Send one request in the open chat and wait for its task to end."""
        js(f"const w = window.abimg.workspace; const s = await w.state(); await w.send(s.thread.id, {json.dumps(prompt)}, 'chat'); return 1")
        t = time.time(); time.sleep(2)
        r = {}
        while time.time() - t < timeout:
            r = js("const s = await window.abimg.workspace.state(); const m = s.thread.messages; return { status: s.thread.task?.status || null, files: m.flatMap(x => x.files || []).map(f => f.path), last: m.at(-1)?.text || null }")
            if r['status'] not in ('queued', 'working', 'review', 'paused'): break
            time.sleep(3)
        r['seconds'] = round(time.time() - t)
        res[label] = r
        print(label, r, flush=True)
        return r

    run('Draw a small red ceramic fox on a wooden desk in soft daylight', 'generate')
    res['generate_pngs'] = sorted(f for d, _, fs in os.walk(OUT) for f in fs if f.endswith('.png'))
    # Hand the picture back to the composer, as Edit This Image does, and change it.
    js("const w = window.abimg.workspace; const s = await w.state(); const f = s.thread.messages.flatMap(m => m.files || []).find(f => f.kind === 'image'); await w['use-image'](s.thread.id, f.id); return 1")
    run('Make it a watercolor painting', 'edit')
    res['all_pngs'] = sorted(os.path.relpath(os.path.join(d, f), OUT) for d, _, fs in os.walk(OUT) for f in fs if f.endswith('.png'))
finally:
    try: drive.js("setTimeout(() => window.close(), 50); return 1")
    except Exception: pass
    try: p.wait(15)
    except subprocess.TimeoutExpired: p.terminate(); p.wait(5)
    if fake.poll() is None: fake.kill()
print(json.dumps(res, indent=1))
