"""Create and verify Windows x64 artifacts from a clean allowlist, never a user directory tree."""
from hashlib import sha256
import json
from pathlib import Path
import shutil
from zipfile import ZipFile, ZIP_DEFLATED

DESKTOP = Path(__file__).resolve().parent
ROOT = DESKTOP.parent
BUILD = DESKTOP / "src-tauri/target/release"
FILES = (
    "README.md", "desktop/README.md", "start.cmd", "start.ps1",
    "group_model.py", "runner.py", "terminal_ui.py", "main.py",
    "commands/groups.example.json",
)


def package():
    version = json.loads((DESKTOP / "src-tauri/tauri.conf.json").read_text("utf-8"))["version"]
    stem = f"BashExecutor-{version}-x64"
    portable = ROOT / (stem + "-portable.zip")
    setup = ROOT / (stem + "-setup.exe")
    installer = BUILD / f"bundle/nsis/BashExecutor_{version}_x64-setup.exe"
    sources = {name: ROOT / name for name in FILES}
    sources["BashExecutor-Preview.exe"] = BUILD / "bash-executor.exe"
    for source in [installer, *sources.values()]:
        if not source.is_file() or source.is_symlink() or not source.resolve().is_relative_to(ROOT):
            raise ValueError(f"Invalid input: {source}")
        if source.suffix == ".exe" and source.read_bytes()[:2] != b"MZ":
            raise ValueError("Expected Windows executable")
    with ZipFile(portable, "w", compression=ZIP_DEFLATED, compresslevel=9) as archive:
        for name, source in sources.items():
            archive.write(source, "BashExecutor/" + name)
    with ZipFile(portable) as archive:
        if archive.testzip() or len(archive.namelist()) != len(sources):
            raise ValueError("Archive verification failed")
        for name, source in sources.items():
            if archive.read("BashExecutor/" + name) != source.read_bytes():
                raise ValueError(f"Content mismatch: {name}")
    shutil.copyfile(installer, setup)
    if installer.read_bytes() != setup.read_bytes():
        raise ValueError("Installer copy mismatch")
    sums = "".join(f"{sha256(path.read_bytes()).hexdigest()}  {path.name}\n" for path in (setup, portable))
    (ROOT / (stem + "-SHA256.txt")).write_text(sums, encoding="ascii")
    print(sums)


if __name__ == "__main__":
    package()
