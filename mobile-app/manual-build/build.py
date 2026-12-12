#!/usr/bin/env python3
"""Manual APK build for the SMS Attendance Scanner (no Gradle:
the sandbox blocks the Gradle daemon's loopback IPC for Java).
Pipeline: extract AARs -> merge manifests -> aapt2 compile/link
-> javac -> d8 -> zipalign -> apksigner (debug key)."""
import os, re, shutil, subprocess, sys, zipfile
import xml.etree.ElementTree as ET

HOME = os.path.expanduser("~")
SDK = os.path.join(HOME, "android-tools/sdk")
BT = os.path.join(SDK, "build-tools/34.0.0")
ANDROID_JAR = os.path.join(SDK, "platforms/android-34/android.jar")
AAPT2 = os.path.join(BT, "aapt2")
PROJECT = os.path.join(HOME, "workspace/your_files/sms-attendance/mobile-app")
WORK = "/home/hatch/apkbuild-work/work"
MAVEN = "/home/hatch/apkbuild-work/maven"
APP_ID = "com.smsattendance.scanner"

SRC_MODULES = [
    # (java dir, res dir, assets dir, manifest)
    (os.path.join(PROJECT, "node_modules/@capacitor/android/capacitor/src/main/java"),
     os.path.join(PROJECT, "node_modules/@capacitor/android/capacitor/src/main/res"),
     os.path.join(PROJECT, "node_modules/@capacitor/android/capacitor/src/main/assets"),
     os.path.join(PROJECT, "node_modules/@capacitor/android/capacitor/src/main/AndroidManifest.xml")),
    (os.path.join(PROJECT, "node_modules/@capacitor-mlkit/barcode-scanning/android/src/main/java"),
     os.path.join(PROJECT, "node_modules/@capacitor-mlkit/barcode-scanning/android/src/main/res"),
     None,
     os.path.join(PROJECT, "node_modules/@capacitor-mlkit/barcode-scanning/android/src/main/AndroidManifest.xml")),
]
APP_MAIN = os.path.join(PROJECT, "android/app/src/main")

ANDROID_NS = "http://schemas.android.com/apk/res/android"
ET.register_namespace("android", ANDROID_NS)

def run(cmd, **kw):
    print("+", " ".join(cmd[:3]), "..." if len(cmd) > 3 else "")
    r = subprocess.run(cmd, capture_output=True, text=True, **kw)
    if r.returncode != 0:
        print(r.stdout[-4000:])
        print(r.stderr[-4000:])
        raise SystemExit(f"FAILED ({r.returncode}): {cmd[0]}")
    return r

def q(tag):
    return f"{{{ANDROID_NS}}}{tag}"

# ---------- 1. extract AARs ----------
def extract_aars():
    with open(os.path.join(os.path.dirname(MAVEN), "resolved-paths.txt")) as f:
        paths = [l.strip() for l in f if l.strip()]
    aars = [p for p in paths if p.endswith(".aar")]
    jars = [p for p in paths if p.endswith(".jar")]
    out = []
    exdir = os.path.join(WORK, "aars")
    for aar in sorted(aars):
        name = os.path.basename(aar)[:-4]
        dest = os.path.join(exdir, name)
        if not os.path.exists(dest):
            os.makedirs(dest)
            with zipfile.ZipFile(aar) as z:
                z.extractall(dest)
        out.append((name, dest))
    return out, jars

# ---------- 2. manifest merge ----------
def manifest_package(path):
    try:
        return ET.parse(path).getroot().get("package")
    except Exception:
        return None

def expand_name(name, pkg):
    if not name or not pkg:
        return name
    if name.startswith("."):
        return pkg + name
    if "." not in name:
        return pkg + "." + name
    return name

def merge_manifests(aar_dirs):
    app_manifest = os.path.join(APP_MAIN, "AndroidManifest.xml")
    tree = ET.parse(app_manifest)
    root = tree.getroot()
    if not root.get("package"):
        root.set("package", APP_ID)  # AGP takes this from `namespace`; aapt2 needs it inline
    app_el = root.find("application")

    def key_of(el):
        return (el.tag, el.get(q("name")))

    def merge_children(dst, src):
        """Merge src's children into dst (used when two library manifests
        declare the SAME component, e.g. MlKitComponentDiscoveryService or
        androidx.startup.InitializationProvider: AGP unions their meta-data,
        it does not drop the second declaration)."""
        seen = {key_of(el) for el in dst}
        for child in list(src):
            k = key_of(child)
            if k not in seen:
                dst.append(child)
                seen.add(k)
            else:
                # same-named grandchild container: merge one level deeper
                for existing in dst:
                    if key_of(existing) == k:
                        merge_children(existing, child)
                        break

    def merge_element(parent, el, index):
        """Add el to parent, or merge into the existing same-key element."""
        k = key_of(el)
        existing = index.get(k)
        if existing is None:
            parent.append(el)
            index[k] = el
        else:
            # copy attributes the existing element lacks, then union children
            for ak, av in el.attrib.items():
                if ak not in existing.attrib:
                    existing.set(ak, av)
            merge_children(existing, el)

    root_index = {key_of(el): el for el in root}
    app_index = {key_of(el): el for el in app_el}

    lib_manifests = [m for (_, _, _, m) in SRC_MODULES if m and os.path.exists(m)]
    for _, dest in aar_dirs:
        lm = os.path.join(dest, "AndroidManifest.xml")
        if os.path.exists(lm):
            lib_manifests.append(lm)

    for lm in lib_manifests:
        try:
            lroot = ET.parse(lm).getroot()
        except Exception as e:
            print(f"  skip manifest {lm}: {e}")
            continue
        pkg = lroot.get("package")
        for el in list(lroot):
            if el.tag in ("uses-sdk", "uses-permission-sdk-23"):
                continue
            if el.tag == "application":
                # AGP also merges <application> ATTRIBUTES from libraries
                # (notably android:appComponentFactory from androidx.core).
                for ak, av in el.attrib.items():
                    if ak not in app_el.attrib:
                        app_el.set(ak, av)
                for child in list(el):
                    name = child.get(q("name"))
                    if name:
                        child.set(q("name"), expand_name(name, pkg))
                    merge_element(app_el, child, app_index)
                continue
            merge_element(root, el, root_index)

    # AGP substitutes ${applicationId} placeholders during the merge; the
    # manual merger must do the same or provider authorities / permission
    # names stay as literal "${applicationId}..." strings, which breaks
    # MlKitInitProvider, androidx.startup, FileProvider lookups at runtime.
    for el in root.iter():
        for ak, av in list(el.attrib.items()):
            if "${applicationId}" in av:
                el.set(ak, av.replace("${applicationId}", APP_ID))

    # Defaults AGP/the app template guarantee and this app relies on:
    # extractNativeLibs=true (ML Kit loads libbarhopper_v3.so at runtime;
    # never rely on the platform default for a hand-built APK) and
    # cleartext HTTP (the app talks to the school PC over plain LAN http).
    if app_el.get(q("extractNativeLibs")) is None:
        app_el.set(q("extractNativeLibs"), "true")
    if app_el.get(q("usesCleartextTraffic")) is None:
        app_el.set(q("usesCleartextTraffic"), "true")
    out = os.path.join(WORK, "AndroidManifest.xml")
    tree.write(out, xml_declaration=True, encoding="utf-8")
    return out

# ---------- 3. resources ----------
def compile_res():
    flats = []
    rdir = os.path.join(WORK, "resflats")
    os.makedirs(rdir, exist_ok=True)
    res_dirs = []
    for _, dest in AAR_DIRS:
        rd = os.path.join(dest, "res")
        if os.path.isdir(rd) and os.listdir(rd):
            res_dirs.append(rd)
    for (_, rd, _, _) in SRC_MODULES:
        if rd and os.path.isdir(rd) and os.listdir(rd):
            res_dirs.append(rd)
    res_dirs.append(os.path.join(APP_MAIN, "res"))  # app last: wins conflicts
    for i, rd in enumerate(res_dirs):
        out = os.path.join(rdir, f"res{i}.zip")
        if not os.path.exists(out):
            run([AAPT2, "compile", "--dir", rd, "-o", out])
        flats.append(out)
    return flats

def link_res(flats, merged_manifest):
    packages = set()
    for _, dest in AAR_DIRS:
        p = manifest_package(os.path.join(dest, "AndroidManifest.xml"))
        if p:
            packages.add(p)
    for (_, _, _, m) in SRC_MODULES:
        p = manifest_package(m)
        if p:
            packages.add(p)
    # Source modules declare their package via Gradle `namespace`, not the manifest.
    packages.add("com.getcapacitor.android")
    packages.add("io.capawesome.capacitorjs.plugins.mlkit.barcodescanning")
    packages.discard(APP_ID)
    gen = os.path.join(WORK, "gen")
    os.makedirs(gen, exist_ok=True)
    base_apk = os.path.join(WORK, "base.apk")
    cmd = [AAPT2, "link", "-o", base_apk, "-I", ANDROID_JAR,
           "--manifest", merged_manifest,
           "--min-sdk-version", "22", "--target-sdk-version", "34",
           "--version-code", "14", "--version-name", "1.2.1",
           "--auto-add-overlay", "--java", gen]
    if packages:
        cmd += ["--extra-packages", ":".join(sorted(packages))]
    for f in flats:
        cmd += ["-R", f]
    run(cmd)
    return base_apk, gen

# ---------- 4. javac ----------
def collect_jars(aar_dirs, plain_jars):
    jars = list(plain_jars)
    for _, dest in aar_dirs:
        cj = os.path.join(dest, "classes.jar")
        if os.path.exists(cj):
            jars.append(cj)
        libs = os.path.join(dest, "libs")
        if os.path.isdir(libs):
            for f in os.listdir(libs):
                if f.endswith(".jar"):
                    jars.append(os.path.join(libs, f))
    return jars

def compile_java(gen, jars):
    srcs = []
    for (jd, _, _, _) in SRC_MODULES:
        for root, _, files in os.walk(jd):
            srcs += [os.path.join(root, f) for f in files if f.endswith(".java")]
    app_java = os.path.join(APP_MAIN, "java")
    for root, _, files in os.walk(app_java):
        srcs += [os.path.join(root, f) for f in files if f.endswith(".java")]
    for root, _, files in os.walk(gen):
        srcs += [os.path.join(root, f) for f in files if f.endswith(".java")]
    classes = os.path.join(WORK, "classes")
    os.makedirs(classes, exist_ok=True)
    listfile = os.path.join(WORK, "sources.txt")
    with open(listfile, "w") as f:
        f.write("\n".join(srcs))
    cp = ":".join([ANDROID_JAR] + jars)
    print(f"javac: {len(srcs)} sources, {len(jars)} classpath jars")
    run(["javac", "-encoding", "UTF-8", "-nowarn", "-cp", cp, "-d", classes, "@" + listfile])
    return classes

# ---------- 5. dex ----------
def make_dex(classes, jars):
    out = os.path.join(WORK, "dex")
    os.makedirs(out, exist_ok=True)
    classes_jar = os.path.join(WORK, "app-classes.jar")
    run(["jar", "cf", classes_jar, "-C", classes, "."])
    cmd = [os.path.join(BT, "d8"), "--lib", ANDROID_JAR, "--min-api", "22",
           "--output", out, classes_jar] + jars
    r = subprocess.run(cmd, capture_output=True, text=True)
    warns = [l for l in (r.stdout + r.stderr).splitlines() if "Warning" in l]
    for w in warns[:10]:
        print("  d8 warn:", w[:200])
    if r.returncode != 0:
        print(r.stdout[-3000:])
        print(r.stderr[-3000:])
        raise SystemExit("d8 FAILED")
    return out

# ---------- 6. assemble ----------
def assemble(base_apk, dexdir, aar_dirs):
    final_unsigned = os.path.join(WORK, "app-unsigned.apk")
    shutil.copy(base_apk, final_unsigned)
    assets = {}  # arcname -> filepath (later wins)
    def add_assets(base, prefix="assets"):
        if not base or not os.path.isdir(base):
            return
        for root, _, files in os.walk(base):
            for f in files:
                full = os.path.join(root, f)
                arc = os.path.join(prefix, os.path.relpath(full, base))
                assets[arc] = full
    for _, dest in aar_dirs:
        add_assets(os.path.join(dest, "assets"))
    for (_, _, ad, _) in SRC_MODULES:
        add_assets(ad)
    add_assets(os.path.join(APP_MAIN, "assets"))
    so_files = {}
    for _, dest in aar_dirs:
        jni = os.path.join(dest, "jni")
        if os.path.isdir(jni):
            for abi in ("arm64-v8a", "armeabi-v7a"):
                d = os.path.join(jni, abi)
                if os.path.isdir(d):
                    for f in os.listdir(d):
                        if f.endswith(".so"):
                            so_files[f"lib/{abi}/{f}"] = os.path.join(d, f)
    with zipfile.ZipFile(final_unsigned, "a", zipfile.ZIP_DEFLATED) as z:
        for f in sorted(os.listdir(dexdir)):
            if f.endswith(".dex"):
                z.write(os.path.join(dexdir, f), f)
        for arc, full in assets.items():
            z.write(full, arc)
        for arc, full in so_files.items():
            # Native libs STORED (uncompressed): with extractNativeLibs=true
            # the installer extracts them; stored entries also stay loadable
            # if a device decides to mmap them from the APK instead.
            zi = zipfile.ZipInfo(arc, date_time=(1980, 1, 1, 0, 0, 0))
            zi.compress_type = zipfile.ZIP_STORED
            zi.external_attr = 0o644 << 16
            with open(full, "rb") as fh:
                z.writestr(zi, fh.read())
    print(f"assembled: {len(assets)} assets, {len(so_files)} native libs")
    return final_unsigned

def sign(unsigned):
    # Persistent keystore OUTSIDE the wiped work dir, so rebuilds keep the
    # SAME signature and install as updates over the previous APK.
    ks = "/home/hatch/apkbuild-work/debug.keystore"
    if not os.path.exists(ks):
        bak = ks + ".bak"
        if os.path.exists(bak):
            shutil.copy(bak, ks)
    if not os.path.exists(ks):
        run(["keytool", "-genkeypair", "-keystore", ks, "-storepass", "android",
             "-keypass", "android", "-alias", "androiddebugkey",
             "-keyalg", "RSA", "-keysize", "2048", "-validity", "10950",
             "-dname", "CN=Android Debug,O=Android,C=US"])
    aligned = os.path.join(WORK, "app-aligned.apk")
    run([os.path.join(BT, "zipalign"), "-f", "-p", "4", unsigned, aligned])
    signed = os.path.join(WORK, "sms-attendance-scanner.apk")
    run([os.path.join(BT, "apksigner"), "sign", "--ks", ks,
         "--ks-pass", "pass:android", "--key-pass", "pass:android",
         "--out", signed, aligned])
    run([os.path.join(BT, "apksigner"), "verify", "--print-certs", signed])
    return signed

if __name__ == "__main__":
    os.environ["JAVA_HOME"] = os.path.join(HOME, "android-tools/jdk")
    os.environ["PATH"] = os.path.join(HOME, "android-tools/jdk/bin") + ":" + os.environ["PATH"]
    if os.path.exists(WORK):
        shutil.rmtree(WORK)
    os.makedirs(WORK)
    AAR_DIRS, plain_jars = extract_aars()
    print(f"{len(AAR_DIRS)} AARs, {len(plain_jars)} plain jars")
    merged = merge_manifests(AAR_DIRS)
    print("manifest merged")
    flats = compile_res()
    print(f"{len(flats)} res packages compiled")
    base_apk, gen = link_res(flats, merged)
    print("resources linked")
    jars = collect_jars(AAR_DIRS, plain_jars)
    classes = compile_java(gen, jars)
    print("java compiled")
    dexdir = make_dex(classes, jars)
    print("dex done:", os.listdir(dexdir))
    unsigned = assemble(base_apk, dexdir, AAR_DIRS)
    signed = sign(unsigned)
    size = os.path.getsize(signed)
    print(f"SIGNED APK: {signed} ({size/1e6:.1f} MB)")
