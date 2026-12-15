"""Force fully-offline operation. Import this FIRST (before mflux / huggingface_hub / transformers).

1. Sets every HF / transformers / telemetry kill-switch env var.
2. Installs a process-wide socket guard: any attempt to open an internet (AF_INET/AF_INET6)
   connection or resolve a hostname raises immediately. Unix-domain sockets (the abimg
   daemon) are still allowed. Set ABIMG_ALLOW_NETWORK=1 to disable the guard (never needed
   for inference; download.sh uses the hf CLI directly, not this code).
"""
import os
import socket

OFFLINE_ENV = {
    "HF_HUB_OFFLINE": "1",
    "TRANSFORMERS_OFFLINE": "1",
    "HF_DATASETS_OFFLINE": "1",
    "HF_HUB_DISABLE_TELEMETRY": "1",
    "HF_HUB_DISABLE_IMPLICIT_TOKEN": "1",
    "HF_HUB_DISABLE_UPDATE_CHECK": "1",
    "DISABLE_TELEMETRY": "1",
    "DO_NOT_TRACK": "1",
    "TORCH_CPP_LOG_LEVEL": "ERROR",
}
for k, v in OFFLINE_ENV.items():
    os.environ[k] = v


class NetworkBlocked(RuntimeError):
    pass


def _is_inet(family):
    return family in (socket.AF_INET, socket.AF_INET6)


def install_guard():
    if os.environ.get("ABIMG_ALLOW_NETWORK") == "1" or getattr(socket, "_abimg_guard", False):
        return
    real_socket = socket.socket

    class GuardedSocket(real_socket):
        def connect(self, addr):
            if _is_inet(self.family):
                raise NetworkBlocked(f"abimg offline guard: blocked connect to {addr!r}")
            return super().connect(addr)

        def connect_ex(self, addr):
            if _is_inet(self.family):
                raise NetworkBlocked(f"abimg offline guard: blocked connect to {addr!r}")
            return super().connect_ex(addr)

        def sendto(self, *a):
            if _is_inet(self.family):
                raise NetworkBlocked("abimg offline guard: blocked sendto")
            return super().sendto(*a)

    def blocked_getaddrinfo(host, *a, **k):
        if host in (None, "localhost", "127.0.0.1", "::1"):
            return _real_gai(host, *a, **k)
        raise NetworkBlocked(f"abimg offline guard: blocked DNS lookup of {host!r}")

    _real_gai = socket.getaddrinfo
    socket.socket = GuardedSocket
    socket.getaddrinfo = blocked_getaddrinfo
    socket.create_connection = lambda addr, *a, **k: (_ for _ in ()).throw(
        NetworkBlocked(f"abimg offline guard: blocked create_connection to {addr!r}"))
    socket._abimg_guard = True


install_guard()
