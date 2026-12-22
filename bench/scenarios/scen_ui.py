# Starts one build of the app, empty, and drives it from a browser.   scen_ui.py <build> <market> <port>
import os, subprocess, sys
import lib
build, market, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
app = lib.App(build, port, f"ui-{market}")
try:
    out = os.path.join(lib.ROOT, "run", "ui", market); subprocess.run(["rm", "-rf", out])
    r = subprocess.run(["node", os.path.join(lib.HERE, "ui.cjs"), app.base, app.email, app.password, os.path.join(lib.ROOT, "data", f"{market}.csv"), out], cwd=lib.HERE, timeout=1500)
    print("exit", r.returncode)
finally:
    app.stop()
