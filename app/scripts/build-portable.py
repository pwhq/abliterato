"""Build the offline CPU engine on the target OS. Run with the portable build requirements installed."""
import importlib.metadata
import os
import platform
from pathlib import Path
import shutil
import subprocess
import sys
import sysconfig

ROOT = Path(__file__).resolve().parents[2]
VENDOR = ROOT / "app/vendor"
SOURCE = Path(os.environ.get("ABIMG_SD_SOURCE", VENDOR / "sd-source")).resolve()
REVISION = "682da3a5331d58b9b2a42e5374cfef77227441b7"
OS = {"darwin": "darwin", "linux": "linux", "win32": "win32"}[sys.platform]
ARCH = {"AMD64": "x64", "x86_64": "x64", "arm64": "arm64", "aarch64": "arm64"}[platform.machine()]
TARGET = f"{OS}-{ARCH}"
WORK = ROOT / "app/build-stage" / TARGET


def run(*args):
    subprocess.run([str(a) for a in args], check=True)


def main():
    if OS not in ('linux','win32') or ARCH != 'x64':
        raise SystemExit('The portable engine targets Windows x64 and Linux x64 only.')
    WORK.mkdir(parents=True, exist_ok=True)
    VENDOR.mkdir(parents=True, exist_ok=True)
    if not SOURCE.exists():
        run("git", "init", SOURCE)
        run("git", "-C", SOURCE, "fetch", "--depth=1", "https://github.com/leejet/stable-diffusion.cpp.git", REVISION)
        run("git", "-C", SOURCE, "checkout", "--detach", "FETCH_HEAD")
    if subprocess.check_output(["git", "-C", SOURCE, "rev-parse", "HEAD"], text=True).strip() != REVISION:
        raise RuntimeError(f"Expected stable-diffusion.cpp {REVISION} at {SOURCE}")
    expected_ggml = subprocess.check_output(["git", "-C", SOURCE, "rev-parse", "HEAD:ggml"], text=True).strip()
    if not (SOURCE / "ggml/.git").exists():
        run("git", "-C", SOURCE, "submodule", "update", "--init", "--depth=1", "ggml")
    if subprocess.check_output(["git", "-C", SOURCE / "ggml", "rev-parse", "HEAD"], text=True).strip() != expected_ggml:
        raise RuntimeError("ggml submodule does not match the pinned engine")
    build = WORK / "cmake"
    cmake = Path(sys.executable).parent / ("cmake.exe" if os.name == "nt" else "cmake")
    if not cmake.exists():
        cmake = "cmake"
    flags = ["-DCMAKE_BUILD_TYPE=Release", "-DSD_BUILD_SHARED_LIBS=ON", "-DSD_BUILD_EXAMPLES=OFF",
             "-DSD_WEBP=OFF", "-DSD_WEBM=OFF", "-DSD_OPENSSL=OFF", "-DGGML_RPC=OFF", "-DGGML_NATIVE=OFF",
             "-DGGML_METAL=OFF", "-DGGML_OPENMP=OFF", "-DSD_MSVC_MP_COUNT=2"]
    if sys.platform == "win32":
        flags.append("-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded")
    run(cmake, "-S", SOURCE, "-B", build, *flags)
    run(cmake, "--build", build, "--config", "Release", "--target", "stable-diffusion", "--parallel", "4")
    name = 'stable-diffusion.dll' if OS == 'win32' else 'libstable-diffusion.so'
    library, = (build / "bin").rglob(name)
    run(sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean", "--onedir", "--name", "abimg",
        "--exclude-module", "mflux", "--exclude-module", "mlx", "--exclude-module", "torch",
        "--specpath", WORK, "--workpath", WORK / "freeze", "--distpath", WORK / "dist",
        "--add-binary", f"{library}{os.pathsep}.", ROOT / "lib/abimg_cli.py")
    bundle = WORK / "dist/abimg"
    binary = bundle / ("abimg.exe" if os.name == "nt" else "abimg")
    env = dict(os.environ, ABIMG_HOME=str(WORK / "probe-home"))
    subprocess.run([binary, "--probe-backend"], env=env, check=True)
    notices = bundle / "licenses"
    notices.mkdir(exist_ok=True)
    for source, dest in [(SOURCE / "LICENSE", "stable-diffusion.cpp.txt"), (SOURCE / "ggml/LICENSE", "ggml.txt"),
                         (ROOT / "LICENSE", "Abliterato.txt"), (Path(sysconfig.get_path("stdlib")) / "LICENSE.txt", "Python.txt")]:
        if source.exists():
            shutil.copy2(source, notices / dest)
    for entry in ["README.md", "LICENSE.darts_clone.txt", "utf8proc/LICENSE.md", "oniguruma/COPYING"]:
        dest = notices / "sd-thirdparty" / entry
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(SOURCE / "thirdparty" / entry, dest)
    for package in ["Pillow", "PyInstaller"]:
        dist = importlib.metadata.distribution(package)
        for entry in dist.files or []:
            if "licenses" in entry.parts or entry.name.upper().startswith(("COPYING", "LICENSE")):
                target = notices / package / Path(*entry.parts[1:]); target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(dist.locate_file(entry), target)
    target = VENDOR / "portable" / TARGET
    if target.exists():
        shutil.rmtree(target)
    shutil.copytree(bundle, target, symlinks=True)
    print(f"Portable engine ready: {target}")


if __name__ == "__main__":
    main()
