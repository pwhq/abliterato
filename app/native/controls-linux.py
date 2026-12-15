"""Read or act on one user-selected desktop app through the local accessibility bus."""
import hashlib
import json
from pathlib import Path
import sys


def perform(request):
    try:
        import gi
        gi.require_version('Atspi', '2.0')
        from gi.repository import Atspi
    except (ImportError, ValueError):
        raise RuntimeError('Install the desktop accessibility bindings (python3-gi and gir1.2-atspi-2.0 on Debian or Ubuntu).')
    desktop = Atspi.get_desktop(0)
    if desktop is None:
        raise RuntimeError('Sign in to a desktop session with accessibility enabled.')
    apps = []
    selected = None
    for i in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(i)
        if not app:
            continue
        try:
            pid = app.get_process_id()
            start = Path(f'/proc/{pid}/stat').read_text().rsplit(')', 1)[1].split()[19]
            key = f'{pid}:{start}'
            apps.append({'name': app.get_name() or str(pid), 'pid': pid, 'bundle': key})
            if request.get('pid') == pid and request.get('bundle') == key:
                selected = app
        except (OSError, IndexError):
            continue  # app closed during enumeration
    op = request['operation']
    if op == 'apps':
        return apps
    if selected is None or selected.get_child_count() == 0:
        raise RuntimeError('Open a window in the selected app, then reconnect it.')
    rows, elements = [], []

    def visit(element, depth):
        if element is None or depth > 14 or len(rows) >= 220:
            return
        role = element.get_role_name()
        if element.get_role() == Atspi.Role.PASSWORD_TEXT:
            return
        action = element.get_action_iface()
        index = next((i for i in range(action.get_n_actions()) if action.get_action_name(i).lower() in ('click', 'press', 'activate', 'toggle')), None) if action else None
        editable = element.get_editable_text_iface()
        readable = element.get_text_iface()
        rows.append({'id': len(rows), 'role': role, 'name': (element.get_name() or '')[:160],
                     'value': Atspi.Text.get_text(readable, 0, min(500, Atspi.Text.get_character_count(readable))) if readable else '',
                     'press': index is not None, 'set': editable is not None})
        elements.append((action, index, editable))
        for i in range(element.get_child_count()):
            if len(rows) >= 220:
                break
            visit(element.get_child_at_index(i), depth + 1)

    visit(selected.get_child_at_index(0), 0)
    revision = hashlib.sha256(json.dumps(rows, sort_keys=True).encode()).hexdigest()
    if op == 'inspect':
        return {'revision': revision, 'controls': rows}
    if request.get('revision') != revision:
        raise RuntimeError('The window changed. Inspect it again before acting.')
    idx = request.get('id')
    if not isinstance(idx, int) or not 0 <= idx < len(rows):
        raise ValueError('Choose a control from the current window.')
    action, index, editable = elements[idx]
    if op == 'press' and index is not None and Atspi.Action.do_action(action, index):
        return {'completed': True}
    if op == 'set' and editable and Atspi.EditableText.set_text_contents(editable, request['text']):
        return {'completed': True}
    raise RuntimeError('The app did not accept this action.')


if __name__ == '__main__':
    try:
        print(json.dumps(perform(json.load(sys.stdin))))
    except Exception as error:
        sys.exit(str(error))
