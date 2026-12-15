"""Pretends to be a daemon from before code versions existed (status has no version); exits on stop."""
import json, os, socket, sys
sock = sys.argv[1]
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM); s.bind(sock); s.listen(4)
while True:
    c, _ = s.accept(); f = c.makefile('rwb')
    try: m = json.loads(f.readline())
    except Exception: c.close(); continue
    print('fake daemon got', m, flush=True)
    if m.get('cmd') == 'status':
        f.write((json.dumps({'done': True, 'msg': f'running pid {os.getpid()}, loaded=None'}) + '\n').encode()); f.flush(); c.close()
    elif m.get('cmd') == 'stop':
        f.write(b'{"done":true,"msg":"stopping"}\n'); f.flush(); c.close(); s.close(); os.unlink(sock); sys.exit(0)
    else:
        f.write(b'{"done":true,"error":"old daemon"}\n'); f.flush(); c.close()
