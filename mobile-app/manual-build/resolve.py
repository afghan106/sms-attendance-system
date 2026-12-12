#!/usr/bin/env python3
"""Minimal Maven resolver: walks POMs (google maven + maven central),
picks the highest requested version per GA (Gradle-style newest-wins),
downloads .aar/.jar artifacts into /home/hatch/apkbuild-work/maven."""
import os, re, sys, urllib.request, xml.etree.ElementTree as ET

REPOS = [
    "https://dl.google.com/dl/android/maven2",
    "https://repo.maven.apache.org/maven2",
]
OUT = "/home/hatch/apkbuild-work/maven"
NS = {"m": "http://maven.apache.org/POM/4.0.0"}

ROOTS = [
    ("androidx.appcompat", "appcompat", "1.6.1"),
    ("androidx.coordinatorlayout", "coordinatorlayout", "1.2.0"),
    ("androidx.core", "core-splashscreen", "1.0.1"),
    ("androidx.core", "core", "1.12.0"),
    ("androidx.activity", "activity", "1.8.0"),
    ("androidx.fragment", "fragment", "1.6.2"),
    ("androidx.webkit", "webkit", "1.9.0"),
    ("org.apache.cordova", "framework", "10.1.1"),
    ("androidx.annotation", "annotation-jvm", "1.6.0"),
    ("org.jetbrains.kotlin", "kotlin-stdlib-jdk7", "1.8.22"),
    ("org.jetbrains.kotlin", "kotlin-stdlib-jdk8", "1.8.22"),
    ("androidx.camera", "camera-camera2", "1.1.0"),
    ("androidx.camera", "camera-core", "1.1.0"),
    ("androidx.camera", "camera-lifecycle", "1.1.0"),
    ("androidx.camera", "camera-view", "1.1.0"),
    ("com.google.mlkit", "barcode-scanning", "17.2.0"),
    ("com.google.android.gms", "play-services-code-scanner", "16.1.0"),
]

def gav_path(g, a, v, filename):
    return f"{g.replace('.', '/')}/{a}/{v}/{filename}"

def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "curl/8"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()

_pom_cache = {}
def fetch_pom(g, a, v):
    key = (g, a, v)
    if key in _pom_cache:
        return _pom_cache[key]
    name = f"{a}-{v}.pom"
    data = None
    for repo in REPOS:
        try:
            data = fetch(f"{repo}/{gav_path(g, a, v, name)}")
            break
        except Exception:
            continue
    if data is None:
        raise RuntimeError(f"POM not found: {g}:{a}:{v}")
    root = ET.fromstring(data)
    _pom_cache[key] = root
    return root

def text(el, tag):
    c = el.find(f"m:{tag}", NS)
    return c.text.strip() if c is not None and c.text else None

def subst(s, props, depth=0):
    if s is None or depth > 5:
        return s
    def rep(m):
        return props.get(m.group(1), m.group(0))
    out = re.sub(r"\$\{([^}]+)\}", rep, s)
    return subst(out, props, depth + 1) if "${" in out else out

class Pom:
    def __init__(self, g, a, v):
        self.g, self.a, self.v = g, a, v
        root = fetch_pom(g, a, v)
        self.root = root
        self.packaging = text(root, "packaging") or "jar"
        props = {}
        pel = root.find("m:properties", NS)
        if pel is not None:
            for child in pel:
                tag = child.tag.split("}")[-1]
                props[tag] = child.text or ""
        props.setdefault("project.version", v)
        props.setdefault("pom.version", v)
        props.setdefault("project.groupId", g)
        props.setdefault("project.artifactId", a)
        self.parent = None
        par = root.find("m:parent", NS)
        parent_props, parent_dm = {}, {}
        if par is not None:
            pg, pa, pv = text(par, "groupId"), text(par, "artifactId"), text(par, "version")
            self.parent = Pom(pg, pa, pv)
            parent_props = self.parent.all_props()
            parent_dm = self.parent.dep_mgmt()
        merged = dict(parent_props)
        merged.update(props)
        self._props = merged
        self._dm_parent = parent_dm

    def all_props(self):
        return self._props

    def dep_mgmt(self):
        dm = dict(self._dm_parent)
        dme = self.root.find("m:dependencyManagement/m:dependencies", NS)
        if dme is not None:
            for d in dme.findall("m:dependency", NS):
                g, a = text(d, "groupId"), text(d, "artifactId")
                v = clean_version(subst(text(d, "version"), self._props))
                scope = text(d, "scope")
                typ = text(d, "type") or "jar"
                if scope == "import" and typ == "pom" and v:
                    try:
                        bom = Pom(g, a, v)
                        for k, val in bom.dep_mgmt().items():
                            dm.setdefault(k, val)
                    except Exception as e:
                        print(f"  warn: BOM import failed {g}:{a}:{v}: {e}", file=sys.stderr)
                elif v:
                    dm[(g, a)] = clean_version(v)
        return dm

    def dependencies(self):
        dm = self.dep_mgmt()
        out = []
        deps = self.root.find("m:dependencies", NS)
        if deps is None:
            return out
        for d in deps.findall("m:dependency", NS):
            g = subst(text(d, "groupId"), self._props)
            a = subst(text(d, "artifactId"), self._props)
            v = clean_version(subst(text(d, "version"), self._props))
            scope = text(d, "scope") or "compile"
            optional = text(d, "optional") == "true"
            typ = text(d, "type") or "jar"
            if not v:
                v = dm.get((g, a))
            if scope not in ("compile", "runtime"):
                continue
            if optional:
                continue
            if typ == "pom":
                # a pom-typed dependency acts like an imported BOM for our purposes
                if v:
                    try:
                        bom = Pom(g, a, v)
                        out.extend(bom.dependencies())
                    except Exception:
                        pass
                continue
            if not v:
                print(f"  warn: no version for {g}:{a} (dep of {self.g}:{self.a})", file=sys.stderr)
                continue
            out.append((g, a, clean_version(v)))
        return out

def clean_version(v):
    if v is None:
        return v
    v = v.strip()
    m = re.fullmatch(r"\[([^\],()]+)\]", v)  # hard single-version range [1.2.3]
    if m:
        return m.group(1).strip()
    return v

def ver_key(v):
    parts = []
    for tok in re.split(r"[.\-_]", str(v)):
        if tok.isdigit():
            parts.append((1, int(tok), ""))
        elif tok:
            parts.append((0, 0, tok))
    return parts

def main():
    constraints = {}
    for g, a, v in ROOTS:
        constraints.setdefault((g, a), set()).add(v)
    resolved = {}
    for _round in range(12):
        changed = False
        for (g, a), versions in list(constraints.items()):
            best = max(versions, key=ver_key)
            if resolved.get((g, a)) != best:
                resolved[(g, a)] = best
                changed = True
        if not changed:
            break
        # expand deps of currently resolved set
        for (g, a), v in list(resolved.items()):
            try:
                pom = Pom(g, a, v)
            except Exception as e:
                print(f"  warn: {e}", file=sys.stderr)
                continue
            for dg, da, dv in pom.dependencies():
                s = constraints.setdefault((dg, da), set())
                if dv not in s:
                    s.add(dv)
    os.makedirs(OUT, exist_ok=True)
    print(f"resolved {len(resolved)} artifacts")
    failures = []
    for (g, a), v in sorted(resolved.items()):
        try:
            pom = Pom(g, a, v)
            packaging = pom.packaging
        except Exception as e:
            failures.append(f"{g}:{a}:{v}: {e}")
            continue
        if packaging == "pom":
            continue
        ext = "aar" if packaging == "aar" else "jar"
        fname = f"{a}-{v}.{ext}"
        dest = os.path.join(OUT, gav_path(g, a, v, fname))
        if os.path.exists(dest):
            continue
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        ok = False
        for repo in REPOS:
            try:
                data = fetch(f"{repo}/{gav_path(g, a, v, fname)}")
                with open(dest, "wb") as f:
                    f.write(data)
                ok = True
                break
            except Exception:
                continue
        if not ok:
            failures.append(f"{g}:{a}:{v} ({ext}) download failed")
    for (g, a), v in sorted(resolved.items()):
        print(f"  {g}:{a}:{v}")
    # exact artifact file list for the manual build (avoids stale versions on disk)
    with open(os.path.join(os.path.dirname(OUT), "resolved-paths.txt"), "w") as f:
        for (g, a), v in sorted(resolved.items()):
            try:
                packaging = Pom(g, a, v).packaging
            except Exception:
                continue
            if packaging == "pom":
                continue
            ext = "aar" if packaging == "aar" else "jar"
            f.write(os.path.join(OUT, gav_path(g, a, v, f"{a}-{v}.{ext}")) + "\n")
    if failures:
        print("FAILURES:")
        for f in failures:
            print("  " + f)
        sys.exit(1)

if __name__ == "__main__":
    main()
