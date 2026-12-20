"""Build the local chat worker and the platform's desktop controls, before packaging."""
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys

APP = Path(__file__).resolve().parents[1]
target = {'darwin': 'darwin', 'win32': 'win32', 'linux': 'linux'}[sys.platform]
arch = os.environ.get('ABIMG_PACKAGE_ARCH') or {'x86_64': 'x64', 'AMD64': 'x64', 'arm64': 'arm64', 'aarch64': 'arm64'}[platform.machine()]
if arch != ('arm64' if target == 'darwin' else 'x64'):
    raise SystemExit(f'Unsupported workspace target: {target}/{arch}')
build = APP / 'build-stage' / f'workspace-{target}-{arch}'
dest = APP / 'vendor/workspace' / f'{target}-{arch}'
cmake = os.environ.get('CMAKE') or shutil.which('cmake') or str(Path(sys.executable).with_name('cmake.exe' if os.name == 'nt' else 'cmake'))
args = [cmake, '-S', str(APP / 'native'), '-B', str(build), '-DCMAKE_BUILD_TYPE=Release',
        '-UFETCHCONTENT_SOURCE_DIR_LLAMA', '-UABLITERATO_LLAMA_ARCHIVE']
if target == 'darwin':
    args.extend(['-DCMAKE_OSX_DEPLOYMENT_TARGET=14.0', '-DCMAKE_OSX_ARCHITECTURES=arm64'])
if os.environ.get('ABIMG_LLAMA_ARCHIVE'):
    args.append('-DABLITERATO_LLAMA_ARCHIVE=' + str(Path(os.environ['ABIMG_LLAMA_ARCHIVE']).resolve(strict=True)))
subprocess.run(args, check=True)
targets = ['abliterato-chat'] + (['abliterato-controls'] if target == 'darwin' else [])
subprocess.run([cmake, '--build', str(build), '--config', 'Release', '--parallel', '6', '--target', *targets], check=True)
subprocess.run([cmake, '--install', str(build), '--config', 'Release', '--prefix', str(dest), '--component', 'workspace'], check=True)
if target == 'linux':
    shutil.copy2(APP / 'native/controls-linux.py', dest / 'controls-linux.py')
    shutil.copy2(APP / 'native/notify-linux.py', dest / 'notify-linux.py')
elif target == 'win32':
    framework = Path(os.environ['WINDIR']) / 'Microsoft.NET/Framework64/v4.0.30319'
    references = [framework / 'WPF' / name for name in ['UIAutomationClient.dll', 'UIAutomationTypes.dll', 'WindowsBase.dll']]
    subprocess.run([str(framework / 'csc.exe'), '/nologo', '/platform:x64', '/reference:System.Web.Extensions.dll',
                    *['/reference:' + str(p) for p in references], '/out:' + str(dest / 'abliterato-controls.exe'),
                    str(APP / 'native/controls-windows.cs')], check=True)
