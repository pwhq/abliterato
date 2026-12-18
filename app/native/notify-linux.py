"""Show one local desktop notification and report activation to the Electron main process."""
import signal
import sys

import gi

gi.require_version('Notify', '0.7')
from gi.repository import GLib, Notify


def main(body, sound_file):
    if not Notify.init('Abliterato'):
        raise RuntimeError('Could not connect to desktop notifications.')
    loop = GLib.MainLoop()
    notification = Notify.Notification.new('Abliterato', body, 'abliterato')
    notification.set_hint('desktop-entry', GLib.Variant('s', 'abliterato'))
    if sound_file:
        notification.set_hint('sound-file', GLib.Variant('s', sound_file))
    else:
        notification.set_hint('suppress-sound', GLib.Variant('b', True))

    def activated(*_):
        print('default', flush=True)
        loop.quit()

    def stop():
        try:
            notification.close()
        finally:
            loop.quit()
        return False

    notification.add_action('default', 'Open', activated)
    notification.connect('closed', lambda *_: loop.quit())
    GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, stop)
    try:
        notification.show()
        loop.run()
    finally:
        Notify.uninit()


if __name__ == '__main__':
    main(*sys.argv[1:])
