"""Offline Chromium guest. One JSON request/reply per line on Docker's stdio."""
import base64
import json
import mimetypes
import os
from pathlib import Path
import stat
import sys
from urllib.parse import quote, unquote, urljoin, urlsplit
from uuid import uuid4

from playwright.sync_api import sync_playwright


ROOT = Path('/workspace')
ORIGIN = 'https://workspace.invalid'
SIZE = {'width': 960, 'height': 640}
CONTROLS = 'a[href],button,input:not([type=hidden]),select,textarea,[role=button],[contenteditable=true]'
# Never read field values. Human input travels only to Chromium, never to chat.
DESCRIBE = """e => [e.tagName, e.type || '', e.getAttribute('autocomplete') || '',
    (e.labels?.[0]?.textContent || e.getAttribute('aria-label') || e.placeholder ||
    (e.matches('a,button,[role=button]') ? e.textContent : '') || e.name || '').trim().slice(0,150),
    e.getAttribute('href'), !!e.disabled,
    e.matches('input[type=checkbox],input[type=radio]') ? (e.checked ? 'checked' : 'unchecked') :
    e.matches('textarea,select,input:not([type=button]):not([type=submit])') ? (e.value ? 'filled' : 'empty') : '']"""


def serve(route):
    url = urlsplit(route.request.url)
    if url.scheme != 'https' or url.netloc != 'workspace.invalid' or route.request.method != 'GET':
        return route.abort()
    if url.path == '/':
        return route.fulfill(content_type='text/html; charset=utf-8', body='<title>Computer</title><h1>Computer workspace</h1><p>Open an HTML file from this computer’s folder to begin.</p>')
    # Walk from an open directory fd. A shell working in another container can
    # replace a path between checks; never follow a link into the browser profile.
    parts = unquote(url.path[1:]).split('/')
    if any(not part or part.startswith('.') for part in parts):
        return route.abort()
    fd = os.open(ROOT, os.O_DIRECTORY)
    try:
        for i, part in enumerate(parts):
            flags = os.O_NOFOLLOW | os.O_NONBLOCK | os.O_RDONLY
            child = os.open(part, flags | (os.O_DIRECTORY if i < len(parts) - 1 else 0), dir_fd=fd)
            os.close(fd)
            fd = child
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size > 8 * 1024 * 1024:
            return route.abort()
        body = os.read(fd, info.st_size)
        mime = mimetypes.guess_type(parts[-1])[0] or 'application/octet-stream'
        return route.fulfill(body=body, content_type=mime, headers={
            'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'self'; base-uri 'none'",
            'X-Content-Type-Options': 'nosniff',
        })
    except (OSError, ValueError):
        return route.fulfill(status=404, body='Workspace file not found')
    finally:
        os.close(fd)


class Browser:
    def __init__(self, ctx):
        self.page = ctx.pages[0] if ctx.pages else ctx.new_page()
        self.page.set_default_timeout(4000)
        self.public = None
        self.document = None
        ctx.route('**/*', self.route)
        ctx.on('page', lambda popup: popup.close() if popup != self.page else None)
        self.page.on('dialog', lambda dialog: dialog.dismiss())
        self.refs = {}
        self.token = None
        self.changes = None
        self.session = uuid4().hex[:6]
        self.serial = 0
        self.page.goto(ORIGIN + '/')

    def route(self, route):
        if not self.public:
            return serve(route)
        # A public document gets its own origin, one response and no access to
        # local pages, executable scripts, form submission or subresources.
        if self.document and route.request.is_navigation_request() and route.request.url == self.preview:
            # Chromium can restart the main request during a site/process swap.
            # Serve the already-approved bytes; there is no second network fetch.
            return route.fulfill(body=self.document['html'], content_type='text/html; charset=utf-8', headers={
                'Content-Security-Policy': "sandbox allow-same-origin; default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'",
                'Cache-Control': 'no-store',
            })
        return route.abort()

    def clear(self):
        self.token = None
        if self.changes:
            try:
                self.changes.evaluate('state => state.observer.disconnect()')
            except Exception:
                pass  # Navigation discarded the old document.
            self.changes.dispose()
            self.changes = None
        for handle, _ in self.refs.values():
            handle.dispose()
        self.refs.clear()

    def snapshot(self):
        self.clear()
        self.serial += 1
        self.token = f'{self.session}-{self.serial}'
        self.changes = self.page.evaluate_handle('''() => {
          const state = {changed: false, observer: new MutationObserver(() => state.changed = true)};
          state.observer.observe(document, {attributes:true, characterData:true, childList:true, subtree:true});
          return state;
        }''')
        rows = []
        controls = {}
        links = {}
        for handle in self.page.locator(CONTROLS).all()[:160]:
            element = handle.element_handle(timeout=1000)
            if element is None or not element.is_visible():
                continue
            desc = element.evaluate(DESCRIBE)
            tag, kind, autocomplete, label, _, disabled, state = desc
            human = kind in ('password', 'file') or any(s in autocomplete for s in ('one-time-code', 'password', 'cc-'))
            if disabled or human:
                rows.append(f'{label or kind}: {"needs the person" if human else "disabled"}')
                element.dispose()
                continue
            ref = 'e' + str(len(self.refs) + 1)
            self.refs[ref] = (element, desc)
            controls[ref] = f'{tag.lower()} {kind}: {label}'
            if self.public and tag == 'A':
                links[ref] = urljoin(self.public, element.get_attribute('href') or '')
                controls[ref] += ' ' + links[ref][:1000]
            rows.append(f'{ref} {controls[ref]}' + (f' [{state}]' if state else ''))
        # Strip form contents, including textarea defaults and editable text.
        text = self.page.locator('body').evaluate('''body => { const copy = body.cloneNode(true);
          copy.querySelectorAll('input,textarea,select,[contenteditable],script,style,noscript,template').forEach(e => e.remove());
          return (copy.textContent || '').replace(/\\s+/g,' ').trim().slice(0,6000) }''')
        return {'snapshot': self.token, 'controls': controls, 'links': links, 'text': '\n'.join([self.public or urlsplit(self.page.url).path, text, *rows])}

    def dispatch(self, req):
        op = req['op']
        if op == 'snapshot':
            return self.snapshot()
        if op == 'invalidate':
            self.clear()
        elif op == 'frame':
            image = self.page.screenshot(type='jpeg', quality=55, timeout=4000)
            return {'jpeg': base64.b64encode(image).decode('ascii'), **SIZE}
        elif op == 'navigate':
            self.clear()
            self.public = None
            self.document = None
            response = self.page.goto(ORIGIN + '/' + quote(req['path'], safe='/'), wait_until='domcontentloaded')
            if not response or not response.ok:
                raise ValueError('The page did not open. Check its workspace path.')
        elif op == 'document':
            self.clear()
            self.public = req['url']
            self.preview = f'https://{uuid4()}.document.invalid/'
            self.document = req
            self.page.goto(self.preview, wait_until='domcontentloaded')
        elif op in ('click', 'type', 'key', 'scroll', 'check_link'):
            if req['snapshot'] != self.token or not self.token or self.changes.evaluate('state => state.changed'):
                raise ValueError('The page changed. Inspect it again.')
            if op == 'scroll':
                self.page.mouse.wheel(0, req['dy'])
            else:
                item = self.refs.get(req['ref'])
                if not item or item[0].evaluate(DESCRIBE) != item[1] or not item[0].is_visible():
                    raise ValueError('The control changed. Inspect the page again.')
                element = item[0]
                if op == 'check_link':
                    return {'text': 'Link checked.'}
                elif op == 'click':
                    element.click()
                elif op == 'type':
                    element.fill(req['text'])
                else:
                    element.press(req['key'])
            self.clear()
        elif op == 'pointer':
            self.page.mouse.click(req['x'], req['y'])
        elif op == 'keyboard':
            if 'text' in req:
                self.page.keyboard.insert_text(req['text'])
            else:
                self.page.keyboard.press(req['key'])
        elif op == 'wheel':
            self.page.mouse.wheel(0, req['dy'])
        else:
            raise ValueError('Unknown computer action.')
        return {'text': 'Action completed. Inspect the page to check the result.'}


with sync_playwright() as playwright:
    # The host has already stopped the previous container. Chromium's stale
    # symlinks may still name its hostname after a power loss.
    for name in ('SingletonLock', 'SingletonSocket', 'SingletonCookie'):
        lock = Path('/profile') / name
        if lock.is_symlink():
            lock.unlink()
    ctx = playwright.chromium.launch_persistent_context('/profile', executable_path='/usr/bin/chromium',
        headless=True, viewport=SIZE, accept_downloads=False, service_workers='block',
        args=['--disable-background-networking', '--disable-sync', '--disable-extensions'])
    browser = Browser(ctx)
    for line in sys.stdin:
        req = json.loads(line)
        try:
            reply = {'value': browser.dispatch(req)}
        except ValueError as error:
            reply = {'error': str(error)}
        except Exception:
            # Browser exceptions can include form values. Never copy them to the transcript.
            reply = {'error': 'The browser could not confirm the action. Inspect the page before continuing.', 'uncertain': True}
        print(json.dumps({'id': req['id'], **reply}), flush=True)
    ctx.close()
