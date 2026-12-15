"""Black-box UI Automator checks on a disposable, read-only AVD."""
import os
import re
import subprocess
import sys
import threading
import time
import xml.etree.ElementTree as ET
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

serial = "emulator-5584"
package = "io.github.lexsv.generalproject"
evidence = Path(os.environ["GP_TOOLS"], "evidence")
url = "http://127.0.0.1:18585"
requests = []
closed = threading.Event()
page = b"""<meta name="viewport" content="width=device-width">
<style>body{font:20px sans-serif}button,a,input{display:block;margin:14px;padding:8px}</style>
<h2>General Project QA</h2><input placeholder="Message">
<a href="/next">Next page</a><a href="https://blocked.invalid/">External link</a>
<button onclick="startStream()">Stream</button><button onclick="control.abort()">Stop</button>
<div id="message">Ready</div>
<a href="/sample.txt">Download</a>
<input type=file onchange="this.files[0].text().then(t=>message.textContent=t)">
<div style="height:120vh">Scroll test</div>
<script>async function startStream(){
window.control = new AbortController();
const r=await fetch('/stream',{method:'POST',signal:control.signal});
const reader=r.body.getReader();
while(true){ const {value,done}=await reader.read();if(done)break;
if(new TextDecoder().decode(value).includes("delta"))message.textContent="Live delta"; }
}</script>"""


class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_response(200)
        file = self.path == "/sample.txt"
        if file:
            self.send_header("Content-Disposition", "attachment; filename=sample.txt")
        self.send_header("Content-Type", "text/plain" if file else "text/html")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(b"Fixture document" if file else b"Second page" if self.path == "/next" else page)

    def do_POST(self):
        requests.append(self.path)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        try:
            for _ in range(600):
                self.wfile.write(b"data: delta\n\n")
                time.sleep(.1)
        except OSError:
            closed.set()


def adb(*args):
    return subprocess.check_output(["adb", "-s", serial, *args], timeout=60)


def shell(*args):
    return adb("shell", *args).decode()


def capture(label):
    (evidence / (label + ".png")).write_bytes(adb("exec-out", "screencap", "-p"))


def find(label, tap=False, retries=7):
    for _ in range(retries):
        time.sleep(.35)
        xml = adb("exec-out", "uiautomator", "dump", "/dev/tty")
        if b"</hierarchy>" not in xml:
            continue
        tree = ET.fromstring(xml[xml.index(b"<?xml"):xml.index(b"</hierarchy>")+12])
        for node in tree.iter("node"):
            if label.lower() in [node.get(k, "").lower() for k in ("text", "content-desc", "class", "resource-id")]:
                if tap:
                    x, y, right, bottom = map(int, re.findall(r"\d+", node.get("bounds")))
                    shell("input", "tap", str((x+right)//2), str((y+bottom)//2))
                return
    capture("failed")
    raise RuntimeError("Element missing: " + label)


def launch(app):
    shell("am", "start", "-W", "-n", app + "/" + package + ".MainActivity")


def connect(address):
    find("android.widget.EditText", True)
    shell("input", "keycombination", "113", "29")
    shell("input", "text", address)
    shell("input", "keyevent", "111")
    find("Connect", True)


def reverse(enabled):
    if enabled:
        adb("reverse", "tcp:18585", "tcp:18585")
    else:
        adb("reverse", "--remove", "tcp:18585")


def run(signed):
    subprocess.run(["mobile/device.sh", "wait"], check=True)
    print("Android", shell("getprop", "ro.build.version.release").strip(),
          re.search(r"Current WebView package.*", shell("dumpsys", "webviewupdate"))[0], flush=True)
    app = package + ".testbed"
    adb("install", "-r", "mobile/android/app/build/outputs/apk/debug/app-debug.apk")
    launch(app)
    find("Connect")
    capture("setup")
    connect(url)
    find("General Project QA")
    capture("loaded")
    shell("log", "-t", "GPTest", "Loopback fixture loaded")
    find("android.widget.EditText", True)
    shell("input", "text", "Synthetic")
    find("Synthetic")
    if "mInputShown=true" in shell("dumpsys", "input_method"):
        shell("input", "keyevent", "BACK")
    find("Next page", True)
    find("Second page")
    shell("input", "keyevent", "BACK")
    find("General Project QA")
    find("External link", True)
    find("Stream", True)
    find("Live delta")
    capture("stream")
    find("Stop", True)
    if not closed.wait(8):
        raise RuntimeError("Stop did not cancel")
    shell("input", "keyevent", "HOME")
    launch(app)
    find("General Project QA")
    find("Download", True)
    find("Save", True)
    time.sleep(1)
    find("No file chosen", True)
    find("sample.txt", True)
    find("Fixture document")
    capture("documents")
    reverse(False)
    shell("am", "force-stop", app)
    launch(app)
    find("Retry connection")
    capture("offline")
    reverse(True)
    find("Retry connection", True)
    find("General Project QA")
    closed.clear()
    find("Stream", True)
    find("Live delta")
    find("Server settings", True)
    connect("https://127.0.0.1:18586")
    find("Cannot verify the server certificate.")
    capture("certificate")
    if not closed.wait(10) or requests != ["/stream", "/stream"]:
        raise RuntimeError("Unexpected replay or lost disconnect")
    adb("install", "-r", signed)
    launch(package)
    connect("https://127.0.0.1:18586")
    find("Cannot verify the server certificate.")
    adb("install", "-r", signed)
    launch(package)
    find("Retry connection")
    capture("signed")
    shell("log", "-t", "GPTest", "Passed synthetic API 36 acceptance")
    print("PASS Android 16 UI Automator acceptance", flush=True)


if __name__ == "__main__":
    import ssl
    import tempfile
    subprocess.run(["mobile/device.sh", "wait"], check=True)
    with tempfile.TemporaryDirectory() as temp, ThreadingHTTPServer(("127.0.0.1", 18585), Fixture) as http, \
            ThreadingHTTPServer(("127.0.0.1", 18586), Fixture) as tls:
        # Short-lived untrusted loopback certificate for the negative TLS check.
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                        "-subj", "/CN=localhost", "-keyout", "test.key", "-out", "test.crt"],
                       cwd=temp, check=True, stderr=subprocess.DEVNULL)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(temp + "/test.crt", temp + "/test.key")
        tls.socket = context.wrap_socket(tls.socket, server_side=True)
        for service in (http, tls):
            threading.Thread(target=service.serve_forever, daemon=True).start()
        reverse(True)
        adb("reverse", "tcp:18586", "tcp:18586")
        try:
            run(sys.argv[1])
        finally:
            for service in (http, tls):
                service.shutdown()
            adb("reverse", "--remove", "tcp:18586")
            reverse(False)
