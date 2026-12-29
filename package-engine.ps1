$ErrorActionPreference='Stop'
Set-Location $PSScriptRoot
$env:PYTHONPATH=Join-Path $PSScriptRoot 'engine_pkgs'
$env:PYTHONUTF8=1
python -m PyInstaller --noconfirm --clean --noupx --onedir --console --name sonora-engine --distpath ./app --workpath ./build --specpath . --paths ./engine_pkgs --hidden-import _cffi_backend --collect-all _soundfile_data --collect-all python_stretch --exclude-module scipy --exclude-module pandas --exclude-module matplotlib --exclude-module torch --exclude-module PyQt5 --exclude-module PySide6 --exclude-module tkinter --exclude-module IPython --exclude-module PIL --exclude-module jupyter --exclude-module lxml --exclude-module pytest --exclude-module numba --exclude-module pydantic ./engine/server.py
if ($LASTEXITCODE -ne 0) {throw '打包失败'}
