"""Starts the built office dashboard via scripts/launch.mjs (needs Node.js).

    python main.py                      serve the dashboard on http://localhost:3000
    python main.py --screenshot out.png save a picture of it and exit

Build first with `npm run build`. This file only forwards to the Node launcher.
"""

import os
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))


def main() -> int:
    node = shutil.which("node")
    if not node:
        print("Node.js is needed to run the dashboard.", file=sys.stderr)
        return 1
    if not os.path.exists(os.path.join(ROOT, "web", ".next", "BUILD_ID")):
        npm = shutil.which("npm") or shutil.which("npm.cmd")
        if not npm or subprocess.call([npm, "run", "build"], cwd=ROOT) != 0:
            print("Building the dashboard failed.", file=sys.stderr)
            return 1
    launcher = os.path.join(ROOT, "scripts", "launch.mjs")
    return subprocess.call([node, launcher, *sys.argv[1:]], cwd=ROOT)


if __name__ == "__main__":
    sys.exit(main())
