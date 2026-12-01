#!/usr/bin/env python3
"""Start the local floor preview independently of a chat's command session."""
import hashlib
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

root = Path(__file__).resolve().parents[1]
url = "http://127.0.0.1:4173/"
folder = root / "docs/mockups/floor"

def ready():
    try:
        with urllib.request.urlopen(url, timeout=1) as response:
            return b"Pitwall" in response.read(4096)
    except (urllib.error.URLError, TimeoutError):
        return False

if ready():
    print(url)
    sys.exit(0)

key = hashlib.sha256(str(root).encode()).hexdigest()[:8]
log_path = Path(tempfile.gettempdir()) / f"pitwall-floor-preview-{key}.log"
with log_path.open("ab") as log:
    server = subprocess.Popen(
        [sys.executable, "-m", "http.server", "4173", "--bind", "127.0.0.1", "--directory", str(folder)],
        stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
        start_new_session=True,
    )
for _ in range(50):
    if server.poll() is not None:
        sys.exit(f"Preview could not start. See {log_path}")
    if ready():
        print(url)
        print(f"Preview process: {server.pid}; log: {log_path}")
        break
    time.sleep(0.1)
else:
    server.terminate()
    sys.exit(f"Preview did not answer. See {log_path}")
