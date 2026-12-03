#!/usr/bin/env python3
"""Pack the extension as a signed CRX3 and write the update manifest that
Chromium's ExtensionInstallForcelist policy points at.

The build number (4th part of the version) is bumped automatically whenever
the packed contents change, so Chromium picks up updates on its own.

Prints the extension ID on stdout.
"""
import argparse
import hashlib
import io
import json
import os
import shutil
import struct
import sys
import tempfile
import zipfile
from pathlib import Path

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa


# --- minimal protobuf encoding for the CRX3 header -------------------------

def _varint(n):
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        out.append(b | (0x80 if n else 0))
        if not n:
            return bytes(out)


def _field(num, data):  # length-delimited field
    return _varint((num << 3) | 2) + _varint(len(data)) + data


# --- keys and IDs ----------------------------------------------------------

def load_or_create_key(path):
    path = Path(path)
    if path.exists():
        return serialization.load_pem_private_key(path.read_bytes(), password=None)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(key.private_bytes(serialization.Encoding.PEM,
                                  serialization.PrivateFormat.PKCS8,
                                  serialization.NoEncryption()))
    return key


def public_der(key):
    return key.public_key().public_bytes(serialization.Encoding.DER,
                                         serialization.PublicFormat.SubjectPublicKeyInfo)


def extension_id(pub_der):
    digest = hashlib.sha256(pub_der).digest()[:16]
    return "".join("abcdefghijklmnop"[int(c, 16)] for c in digest.hex())


# --- packing ---------------------------------------------------------------

def zip_dir(src):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for p in sorted(Path(src).rglob("*")):
            if p.is_file():
                info = zipfile.ZipInfo(str(p.relative_to(src)), date_time=(2020, 1, 1, 0, 0, 0))
                info.compress_type = zipfile.ZIP_DEFLATED
                info.external_attr = 0o644 << 16
                z.writestr(info, p.read_bytes())
    return buf.getvalue()


def crx3(zip_bytes, key):
    pub = public_der(key)
    crx_id = hashlib.sha256(pub).digest()[:16]
    signed_data = _field(1, crx_id)
    to_sign = (b"CRX3 SignedData\x00" + struct.pack("<I", len(signed_data))
               + signed_data + zip_bytes)
    sig = key.sign(to_sign, padding.PKCS1v15(), hashes.SHA256())
    proof = _field(1, pub) + _field(2, sig)
    header = _field(2, proof) + _field(10000, signed_data)
    return b"Cr24" + struct.pack("<II", 3, len(header)) + header + zip_bytes


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True, help="extension source directory")
    ap.add_argument("--key", required=True, help="PEM private key (created if missing)")
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--server", required=True, help="e.g. http://127.0.0.1:8080")
    ap.add_argument("--token", required=True, help="kiosk token baked into config.js")
    args = ap.parse_args()

    out = Path(args.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    key = load_or_create_key(args.key)
    ext_id = extension_id(public_der(key))

    with tempfile.TemporaryDirectory() as tmp:
        build = Path(tmp) / "ext"
        shutil.copytree(args.src, build)
        (build / "config.js").write_text(
            "const MM_CONFIG = " + json.dumps({"server": args.server, "token": args.token}) + ";\n")
        manifest = json.loads((build / "manifest.json").read_text())
        base_version = manifest["version"]

        # Bump the build number only when the contents actually change.
        content_hash = hashlib.sha256(zip_dir(build)).hexdigest()
        state_path = out / "build.json"
        state = json.loads(state_path.read_text()) if state_path.exists() else {}
        if state.get("hash") != content_hash or state.get("base") != base_version:
            state = {"hash": content_hash, "base": base_version,
                     "build": state.get("build", 0) + 1}
            state_path.write_text(json.dumps(state))
        version = f"{base_version}.{state['build']}"

        manifest["version"] = version
        manifest["update_url"] = args.server + "/extension/update.xml"
        (build / "manifest.json").write_text(json.dumps(manifest, indent=2))
        (out / "math-minutes.crx").write_bytes(crx3(zip_dir(build), key))

    (out / "update.xml").write_text(
        "<?xml version='1.0' encoding='UTF-8'?>\n"
        "<gupdate xmlns='http://www.google.com/update2/response' protocol='2.0'>\n"
        f"  <app appid='{ext_id}'>\n"
        f"    <updatecheck codebase='{args.server}/extension/math-minutes.crx' version='{version}' />\n"
        "  </app>\n"
        "</gupdate>\n")
    print(f"packed version {version}", file=sys.stderr)
    print(ext_id)


if __name__ == "__main__":
    main()
