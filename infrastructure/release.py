"""Release controller. The .yml files use the JSON subset of YAML 1.2."""
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import urllib.request

COMPONENTS = ("web", "backend")
PLATFORM = "linux/amd64"
CONFIG = 1
RECEIPT = Path(".release/verified.json")
SEMVER = r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}"
SHA = r"sha256:[0-9a-f]{64}"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def run(*args):
    subprocess.run(args, check=True, stdout=sys.stderr)


def version(value):
    require(isinstance(value, str) and re.fullmatch(SEMVER, value), "Expected MAJOR.MINOR.PATCH")
    return value


def repo(name):
    return "ghcr.io/lexsv/general-project-" + name


def image_tags(product, source):
    return {name: repo(name) + ":" + product + "-" + source for name in COMPONENTS}


def validate(m, *, pilot=False):
    require(set(m) == {"release", "platform", "configVersion", "source", "status", *COMPONENTS},
            "Incomplete or unexpected manifest fields")
    version(m["release"])
    require(m["status"] == ("pilot" if pilot else "verified") and m["platform"] == PLATFORM, "Draft or unsupported platform")
    require(type(m["configVersion"]) is int and m["configVersion"] == CONFIG, "Wrong deploy configuration")
    require(re.fullmatch("[a-f0-9]{40}", m["source"]), "Invalid revision")
    for name in COMPONENTS:
        c = m[name]
        require(set(c) == {"image", "digest", "version"} and c["image"] == repo(name), "Unexpected image")
        require(version(c["version"]) == m["release"], "Component version drift")
        require(re.fullmatch(SHA, c["digest"]), "Missing registry digest")
    return m


def selected(release):
    if not release:
        release = json.loads(Path("releases/current.yml").read_text())["release"]
    path = Path("releases") / version(release) / "manifest.yml"
    import candidate
    import mobile_release
    full = candidate.load(path)
    android = mobile_release.validate(full.pop("android"))
    m = validate(full)
    require(android["version"] == m["release"], "Android version drift")
    if output("git", "ls-tree", "--name-only", m["source"], "VERSION"):
        require(candidate.versions(m["source"]) == (release, android["versionCode"]) and
                android["source"] == m["source"], "Product metadata differs from source")
    run("git", "merge-base", "--is-ancestor", android["source"], m["source"])
    for key, filename in (("version", "VERSION"), ("versionCode", "VERSION_CODE")):
        require(output("git", "show", android["source"] + ":mobile/" + filename) == str(android[key]),
                "Android version differs from build source")
    require(m["release"] == release, "Release path mismatch")
    run("git", "merge-base", "--is-ancestor", m["source"], "HEAD")
    for name in COMPONENTS:
        require(output("git", "show", m["source"] + ":" + name + "/VERSION") == m[name]["version"],
                "Component version differs from build source")
    return m


def inspect_image(ref, revision, name, number):
    info = json.loads(output("docker", "image", "inspect", ref))[0]
    require(info["Os"] + "/" + info["Architecture"] == PLATFORM, "Incorrect image platform")
    labels = info["Config"]["Labels"]
    for field, expected in (("revision", revision), ("version", number), ("title", name)):
        require(labels.get("org.opencontainers.image." + field) == expected, "Incorrect image " + field)
    require(info["Config"]["User"] == "node", "Expected non-root image")
    layers = info["RootFS"]["Layers"]
    require(isinstance(layers, list) and layers and all(re.fullmatch(SHA, d) for d in layers),
            "Missing or invalid filesystem layers")
    return info["Id"], layers


def bind_archive(component):
    # Some Docker drivers return only the manifest digest in BuildKit metadata.
    require(component in COMPONENTS, "Unknown component")
    path = Path(".release", component + "-build.json")
    build = json.loads(path.read_text())
    if "containerimage.config.digest" in build:
        return
    digest = build["containerimage.digest"]
    require(re.fullmatch(SHA, digest), "Invalid manifest digest")
    with tarfile.open(".release/check.tar", "r:") as archive:
        blob = archive.getmember("blobs/sha256/" + digest[7:])
        require(blob.isfile() and blob.size < 1024 * 1024, "Expected an image manifest")
        raw = archive.extractfile(blob).read()
    require("sha256:" + hashlib.sha256(raw).hexdigest() == digest, "Image manifest hash mismatch")
    build["containerimage.config.digest"] = json.loads(raw)["config"]["digest"]
    path.write_text(json.dumps(build))


def verified_config(local, build, scanned):
    # Docker classic uses the config ID. The containerd store can use the manifest ID.
    config = build["containerimage.config.digest"]
    manifest = build["containerimage.digest"]
    require(re.fullmatch(SHA, config) and re.fullmatch(SHA, manifest), "Invalid BuildKit metadata")
    require(local in (config, manifest), "Unexpected local image")
    require(scanned == config, "Scan does not cover tested image")
    return config


def registry_config(tag):
    result = subprocess.run(["docker", "buildx", "imagetools", "inspect", "--raw", tag],
                            capture_output=True, text=True)
    if result.returncode:
        error = result.stderr.lower().strip()
        require(error.endswith(tag.lower() + ": not found") or "manifest unknown" in error,
                "Cannot verify registry tag availability")
        return None
    config = json.loads(result.stdout)["config"]["digest"]
    require(re.fullmatch(SHA, config), "Invalid registry configuration")
    return config


def existing_image(tag, image):
    config = registry_config(tag)
    if config is None:
        return False
    require(config == image, "Version tag already used for different content")
    return True


def check_manifest(raw, config, count):
    manifest = json.loads(raw)
    require(isinstance(manifest, dict) and manifest.get("schemaVersion") == 2, "Expected image manifest")
    oci = "application/vnd.oci.image."
    docker = "application/vnd.docker."
    types = {
        oci + "manifest.v1+json": (oci + "config.v1+json",
                                  {oci + "layer.v1.tar" + suffix for suffix in ("", "+gzip", "+zstd")}),
        docker + "distribution.manifest.v2+json": (docker + "container.image.v1+json",
                                                  {docker + "image.rootfs.diff.tar.gzip"}),
    }
    require(manifest.get("mediaType") in types, "Unsupported image manifest")
    config_type, layer_types = types[manifest["mediaType"]]
    layers = manifest.get("layers")
    require(isinstance(layers, list) and len(layers) == count and count > 0, "Unexpected layer count")
    for descriptor in [manifest.get("config"), *layers]:
        require(isinstance(descriptor, dict) and type(descriptor.get("size")) is int
                and descriptor["size"] > 0 and isinstance(descriptor.get("digest"), str)
                and re.fullmatch(SHA, descriptor["digest"]) and "urls" not in descriptor,
                "Invalid image descriptor")
    require(manifest["config"].get("mediaType") == config_type
            and manifest["config"]["digest"] == config, "Incorrect registry configuration")
    require(all(layer.get("mediaType") in layer_types for layer in layers), "Unsupported layer type")
    return "sha256:" + hashlib.sha256(raw).hexdigest()


def verify_registry(tag, name, number, receipt):
    config = receipt["configs"][name]
    layers = receipt["layers"][name]
    inspect = ["docker", "buildx", "imagetools", "inspect", "--raw"]
    raw = subprocess.check_output([*inspect, tag])
    digest = check_manifest(raw, config, len(layers))
    pinned = repo(name) + "@" + digest
    require(subprocess.check_output([*inspect, pinned]) == raw, "Immutable manifest digest mismatch")
    run("docker", "pull", "--platform", PLATFORM, pinned)
    local, pulled = inspect_image(pinned, receipt["source"], name, number)
    # Classic Docker identifies the config. Containerd uses the manifest bound to it above.
    require(local in (config, digest) and pulled == layers, "Pulled artifact differs from tested image")
    return digest


def publish(release):
    path = Path("releases") / version(release) / "manifest.yml"
    import candidate
    require(not path.exists() or candidate.load(path)["status"] == "draft", "Release already exists")
    require(not output("git", "status", "--porcelain"), "Dirty source")
    receipt = candidate.load(RECEIPT)
    revision = output("git", "rev-parse", "HEAD")
    require(receipt["source"] == revision and receipt["checks"] == "passed", "Re-run pnpm verify")
    import mobile_release
    product, code = candidate.versions()
    require(product == release and receipt["release"] == product and
            receipt["sourceTree"] == output("git", "rev-parse", "HEAD^{tree}"), "Stale product receipt")
    android = mobile_release.checked(receipt["android"], revision)
    require(android["version"] == product and android["versionCode"] == code, "Wrong APK version")
    require(receipt["android"]["unsignedSha256"] == receipt["unsignedSha256"] ==
            hashlib.sha256(mobile_release.UNSIGNED.read_bytes()).hexdigest(),
            "Unsigned APK changed since verification")
    manifest = dict(release=release, source=revision, configVersion=CONFIG, platform=PLATFORM, status="verified")
    for name in COMPONENTS:
        number = version(Path(name, "VERSION").read_text().strip())
        image = receipt[name]
        require(re.fullmatch(SHA, image) and re.fullmatch(SHA, receipt["configs"][name])
                and inspect_image(image, revision, name, number) == (image, receipt["layers"][name]),
                "Missing verified local image")
        manifest[name] = dict(image=repo(name), version=number)
    # Tags identify the product and build commit. Deployment pins the checked registry digests.
    tags = image_tags(product, revision)
    import reservation
    tip, state = reservation.claim_manual(revision, receipt)
    existing = {n: existing_image(tags[n], receipt["configs"][n]) for n in COMPONENTS}
    for name in COMPONENTS:
        tag = tags[name]
        if not existing[name]:
            run("docker", "tag", receipt[name], tag)
            run("docker", "push", "--platform", PLATFORM, tag)
        manifest[name]["digest"] = verify_registry(tag, name, manifest[name]["version"], receipt)
    result = dict(validate(manifest), android=android)
    reservation.complete(tip, state, android, dict(manifest=result))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(result, indent=2) + "\n")
    print("Review", path, "before separately updating releases/current.yml")


def health(port, numbers, env="PROD"):
    for path in ["/", "/api/health", "/api/version"]:
        url = f"http://127.0.0.1:{port}{path}"
        with urllib.request.urlopen(url, timeout=5) as response:
            require(response.status == 200 and response.url == url, "Unexpected health response")
            body = response.read().decode()
        if path == "/":
            for key, value in (("web-version", numbers["web"]), ("app-environment", env)):
                require(f'name="{key}" content="{value}"' in body, "Wrong frontend version or environment")
        if path == "/api/version":
            info = json.loads(body)
            require(info["version"] == numbers["backend"] and info["environment"] == env, "Wrong API identity")
    print(env, "verified", numbers)


def pilot_compose(source):
    # Only an administrator can stage this one-revision opt-in on the VPS.
    require(Path("pilot.sha").read_text().strip() == source, "Pilot revision not authorized")
    project = "general-project-pilot"
    for service, volume, dest in (("backend", "application-data", "/app/data"),
                                  ("qdrant", "vectors", "/qdrant/storage")):
        mounts = json.loads(output("docker", "inspect", "--format", "{{json .Mounts}}",
                                   f"{project}-{service}-1"))
        require(any(v.get("Name") == project + "_" + volume and v["Destination"] == dest
                    for v in mounts), "Existing pilot volume required")
    compose = ["docker", "compose", "-p", project, "-f", "compose.prod.yml"]
    for name in ("pilot", "vectors", "images"):
        compose.extend(["--env-file", f"/opt/{project}/{name}.env"])
    return compose


def deploy(m):
    # Installed as an owner-controlled forced command. Never accept shell input or paths.
    pilot = Path("pilot.sha").is_file()
    validate(m, pilot=pilot)
    compose = pilot_compose(m["source"]) if pilot else [
        "docker", "compose", "--env-file", "runtime.env", "-p", "general-project-prod",
        "-f", "compose.prod.yml"]
    for name in COMPONENTS:
        c = m[name]
        ref = repo(name) + "@" + c["digest"]
        run("docker", "pull", "--platform", PLATFORM, ref)
        inspect_image(ref, m["source"], name, c["version"])
        os.environ[name.upper() + "_REPOSITORY"] = repo(name)
        os.environ[name.upper() + "_SHA256"] = c["digest"].split(":")[1]
    run(*compose, "config", "-q")
    targets = ["--no-deps", "--pull", "never", "backend", "frontend"] if pilot else []
    run(*compose, "up", "-d", "--no-build", "--force-recreate", "--wait", "--wait-timeout", "150", *targets)
    port = output(*compose, "port", "backend", "8080").split(":")[-1]
    health(int(port), {name: m[name]["version"] for name in COMPONENTS})
    if pilot:
        for name, service in (("web", "frontend"), ("backend", "backend")):
            running = output("docker", "inspect", "--format", "{{.Config.Image}}",
                             output(*compose, "ps", "-q", service))
            require(running == repo(name) + "@" + m[name]["digest"], "Wrong running image")
    active = Path("pilot-active.json" if pilot else "active.json")
    active.with_suffix(".tmp").write_text(json.dumps(m))
    active.with_suffix(".tmp").replace(active)


@contextlib.contextmanager
def single_writer():
    """Serialize the protected writer account across its clean checkouts."""
    import fcntl
    with (Path.home() / ".general-project-publication.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


if __name__ == "__main__":
    command, *args = sys.argv[1:]
    if command in ("check-version", "check-tag", "prepare-version", "candidate", "check-candidate"):
        import candidate
        if command == "check-version":
            print(*candidate.versions())
        elif command == "check-tag":
            product, code = candidate.versions()
            require(args == ["android-v" + product], "Tag/version mismatch")
            head = output("git", "rev-parse", "HEAD")
            require(output("git", "rev-parse", "refs/tags/" + args[0] + "^{commit}") == head,
                    "Tag does not target checkout")
            candidate.available(product, code, head)
        elif command == "prepare-version":
            require(not output("git", "status", "--porcelain"), "Start from a clean tree")
            print(*candidate.prepare(*args))
        elif command == "candidate":
            print(json.dumps(candidate.new_candidate(*args), indent=2))
        else:
            print(candidate.inspect_candidate(*args))
    elif command == "publish":
        publish(*args)
    elif command == "select":
        print(json.dumps(selected(*args)))
    elif command == "select-pilot":
        import candidate
        manifest = validate(candidate.loads(sys.stdin.read()), pilot=True)
        require(manifest["source"] == args[0] == output("git", "rev-parse", "HEAD") and
                manifest["release"] == candidate.versions()[0], "Pilot source mismatch")
        print(json.dumps(manifest))
    elif command == "deploy":
        os.chdir(Path(__file__).resolve().parent)
        deploy(json.loads(sys.stdin.buffer.read(8193)))
    elif command == "bind-archive":
        bind_archive(*args)
    elif command == "health":
        health(int(args[0]), {n: Path(n, "VERSION").read_text().strip() for n in COMPONENTS}, args[1])
    else:
        import promotion
        import reservation
        operations = {
            "reserve": (reservation.reserve, contextlib.nullcontext),
            "terminate": (reservation.terminate, contextlib.nullcontext),
            "bind-run": (promotion.bind_run, contextlib.nullcontext),
            "record-build": (promotion.record_build, contextlib.nullcontext),
            "validate-run": (promotion.validate_attempt, contextlib.nullcontext),
            "approval-subject": (promotion.approval_subject, contextlib.nullcontext),
            "authorize-signing": (promotion.authorize_signing, contextlib.nullcontext),
            "revoke-approval": (promotion.revoke, single_writer),
            "approve-pr": (promotion.approve, contextlib.nullcontext),
            "signing-gate": (promotion.signing_gate, contextlib.nullcontext),
            "finalize": (promotion.finalize, single_writer),
            "retire-tagged": (promotion.retire_tagged, single_writer),
            "resume-publication": (promotion.resume_publication, single_writer),
        }
        if command not in operations:
            sys.exit("Unsupported release operation")
        action, guard = operations[command]
        with guard(), contextlib.redirect_stdout(sys.stderr):
            result = action(*args)
        print(json.dumps(result, sort_keys=True) if isinstance(result, dict) else result)
