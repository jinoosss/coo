#!/usr/bin/env python3
"""Run golangci-lint and `go test -cover` over Gno packages.

gno has no coverage and no style linter, so this copies each Gno package
(*.gno -> *.go) into a throw-away Go module named "gno.land", adds a small
shim per package for the Gno builtins Go lacks (address, realm, cross,
revive, istypednil), stubs the chain/... and testing stdlibs (scripts/gocheck/shim),
vendors gno.land/... dependencies from the repo or $GNOROOT/examples
(discovered from gnomod.toml `module = ...` lines), and maps every reported
position back to the original .gno file. Line numbers are preserved: the
only source rewrites are import paths, `func init(cur realm)` ->
`func gnoshimInitN(cur realm)` and `func TestX(cur realm, t *testing.T)` ->
`func gnoshimTestX(...)` (a generated TestX wrapper calls it), and a bare
`cross` argument -> `cross(nil)`. lll is re-checked on the original text of
rewritten lines; columns on those lines may be off by the rename.

Usage: gocheck.py lint|cover [--no-fail] [--keep] [dirs...]
"""

import argparse
import collections
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.realpath(__file__))
CONTRACTS = os.path.dirname(os.path.dirname(HERE))
SHIM_SRC = os.path.join(HERE, "shim")
CONFIG = os.path.join(HERE, "golangci.yaml")
MODULE = "gno.land"
SHIM_PKG = MODULE + "/zgnoshim"
# Gno stdlibs replaced by hand-written stubs in shim/.
SHIM_STD = {"chain", "chain/banker", "chain/runtime", "chain/runtime/unsafe", "testing", "time"}
LLL_MAX = 120
FORMATTERS = ("gofmt", "gofumpt", "goimports")
SHIM_PREFIX = "zz_gnoshim"

RE_MODULE = re.compile(r'^\s*module\s*=\s*"([^"]+)"', re.M)
RE_PACKAGE = re.compile(r"^package\s+(\w+)", re.M)
RE_IMPORT_BLOCK = re.compile(r"^import\s*\((.*?)^\)", re.S | re.M)
RE_IMPORT_ONE = re.compile(r'^import\s+(?:[\w.]+\s+)?"([^"]+)"', re.M)
RE_INIT = re.compile(r"^func init\((\w+) realm\)", re.M)
RE_REALM_TEST = re.compile(r"^func (Test\w*)\((\w+) realm, (\w+) \*testing\.T\)", re.M)
RE_NATIVE = re.compile(r"^(func (\w+)\([^{}\n]*?)(\s*//.*)?$", re.M)
RE_BARE_CROSS = re.compile(r"(?<=[(,])(\s*)cross(?=\s*[,)])")


class PkgError(Exception):
    """A package cannot be converted (it is skipped, the run fails)."""


def die(msg):
    print("gocheck: " + msg, file=sys.stderr)
    sys.exit(2)


def run(cmd, cwd=None, env=None, check=True, capture=True):
    p = subprocess.run(cmd, cwd=cwd, env=env, text=True,
                       stdout=subprocess.PIPE if capture else None,
                       stderr=subprocess.PIPE if capture else None)
    if check and p.returncode != 0:
        die("%s failed (%d):\n%s%s" % (" ".join(cmd), p.returncode, p.stdout or "", p.stderr or ""))
    return p


def gnoroot():
    if os.environ.get("GNOROOT"):
        return os.environ["GNOROOT"]
    out = run(["gno", "env", "GNOROOT"]).stdout.strip()
    return out.split("=", 1)[-1].strip('"')


def read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def index_modules(root, skip=()):
    """module path -> dir, from gnomod.toml files under root."""
    out = {}
    for d, dirs, files in os.walk(root):
        dirs[:] = [x for x in dirs if not x.startswith(".") and x not in skip]
        if "gnomod.toml" in files:
            m = RE_MODULE.search(read(os.path.join(d, "gnomod.toml")))
            if m:
                out[m.group(1)] = d
    return out


def gno_files(d, tests):
    out = []
    for f in sorted(os.listdir(d)):
        if not f.endswith(".gno") or f.endswith("_filetest.gno"):
            continue
        if f.endswith("_test.gno") and not tests:
            continue
        out.append(f)
    return out


def imports_of(text):
    paths = []
    for blk in RE_IMPORT_BLOCK.findall(text):
        for line in blk.splitlines():
            line = line.split("//", 1)[0]
            paths += re.findall(r'"([^"]+)"', line)
    paths += RE_IMPORT_ONE.findall(text)
    return paths


def rewrite_imports(text, mapping):
    def fix(seg):
        for old, new in mapping.items():
            seg = seg.replace('"%s"' % old, '"%s"' % new)
        return seg

    text = RE_IMPORT_BLOCK.sub(lambda m: fix(m.group(0)), text)
    return RE_IMPORT_ONE.sub(lambda m: fix(m.group(0)), text)


class Builder:
    def __init__(self, groot, tmp):
        self.groot = groot
        self.tmp = tmp
        self.src = os.path.join(tmp, "src")
        self.mods = index_modules(os.path.join(groot, "examples"))
        self.mods.update(index_modules(CONTRACTS, skip={"scripts", "node_modules"}))
        self.gostd = set(run(["go", "list", "std"], env=go_env(tmp)).stdout.split())
        self.done = set()
        self.tested = set()  # packages copied with their tests
        self.origin = {}       # rel .go path in module -> original .gno path
        self.rewritten = {}    # rel .go path -> {line: "init"|"test"}
        self.pkgs = {}         # import path -> dir in module

    def classify(self, path):
        """Return (new import path, source dir, kind) for a Gno import path."""
        if path in SHIM_STD:
            return SHIM_PKG + "/" + path, None, "shim"
        if path.startswith(MODULE + "/"):
            if path not in self.mods:
                raise PkgError("cannot resolve %s (no gnomod.toml with that module in the repo or $GNOROOT/examples)"
                               % path)
            return path, self.mods[path], "gno"
        if path in self.gostd:
            return path, None, "gostd"
        d = os.path.join(self.groot, "gnovm", "stdlibs", path)
        if os.path.isdir(d):
            return SHIM_PKG + "/std/" + path, d, "gnostd"
        raise PkgError("unsupported import %r" % path)

    def add(self, path, tests=False):
        """Copy package `path` (and its deps) into the module."""
        # A target first copied as a dependency (no tests) is copied again
        # with its tests.
        if path in self.done and (not tests or path in self.tested):
            return
        self.done.add(path)
        if tests:
            self.tested.add(path)
        newpath, srcdir, kind = self.classify(path)
        if kind in ("shim", "gostd"):
            return
        dest = os.path.join(self.src, newpath[len(MODULE) + 1:])
        self.pkgs[path] = dest
        files = gno_files(srcdir, tests)
        texts = {f: read(os.path.join(srcdir, f)) for f in files}
        if kind == "gnostd":
            # Natives (body-less funcs) get a panicking body: fine for
            # type-checking and lint, fatal only if a test reaches them.
            for f, t in texts.items():
                texts[f] = RE_NATIVE.sub(
                    lambda m: '%s { panic("gocheck: native %s.%s is not stubbed") }%s' % (
                        m.group(1).rstrip(), path, m.group(2), m.group(3) or ""), t)
        mapping = {}
        for t in texts.values():
            for imp in imports_of(t):
                self.add(imp)
                np = self.classify(imp)[0]
                if np != imp:
                    mapping[imp] = np
        by_pkg = collections.defaultdict(list)
        for f, t in texts.items():
            m = RE_PACKAGE.search(t)
            if not m:
                raise PkgError("no package clause in " + os.path.join(srcdir, f))
            by_pkg[m.group(1)].append(f)
        base = min(by_pkg, key=lambda n: n.endswith("_test"))
        for name, fs in by_pkg.items():
            inits, tests_ = [], []
            used = ""
            for f in fs:
                t = rewrite_imports(texts[f], mapping)
                rel = os.path.relpath(os.path.join(dest, f[:-4] + ".go"), self.src)
                marks = {}

                def on_init(m, marks=marks, t=t):
                    inits.append("gnoshimInit%d" % (len(inits) + 1))
                    marks[t.count("\n", 0, m.start()) + 1] = "init"
                    return "func %s(%s realm)" % (inits[-1], m.group(1))

                def on_test(m, marks=marks, t=t):
                    tests_.append(m.group(1))
                    marks[t.count("\n", 0, m.start()) + 1] = "test"
                    return "func gnoshim%s(%s realm, %s *testing.T)" % m.group(1, 2, 3)

                t = RE_INIT.sub(on_init, t)
                t = RE_REALM_TEST.sub(on_test, t)
                for m in RE_BARE_CROSS.finditer(t):
                    marks.setdefault(t.count("\n", 0, m.start()) + 1, "cross")
                t = RE_BARE_CROSS.sub(r"\1cross(nil)", t)
                used += t
                write(os.path.join(self.src, rel), t)
                self.origin[rel] = os.path.join(srcdir, f)
                self.rewritten[rel] = marks
            is_test = name != base or all(f.endswith("_test.gno") for f in fs)
            self.write_shim(dest, name, path, is_test, used, inits, tests_)

    def write_shim(self, dest, name, pkgpath, is_test, src, inits, tests):
        decls = ['import gnoshim "%s"' % SHIM_PKG, "",
                 "type (\n\taddress = gnoshim.Address\n\trealm   = gnoshim.Realm\n)", "",
                 "var _ address"]
        if re.search(r"\bcross\(", src) and not re.search(r"^func cross\(", src, re.M):
            decls.append('func cross(r realm) realm { return gnoshim.Cross(r, "%s") }' % pkgpath)
        if re.search(r"\brevive\(", src) and not re.search(r"^func revive\(", src, re.M):
            decls.append("func revive(f func()) any { return gnoshim.Revive(f) }")
        if re.search(r"\bistypednil\(", src) and not re.search(r"^func istypednil\(", src, re.M):
            decls.append("func istypednil(x any) bool { return gnoshim.IsTypedNil(x) }")
        if inits:
            calls = "".join('\t%s(gnoshim.InitRealm("%s"))\n' % (f, pkgpath) for f in inits)
            decls.append("func init() {\n%s}" % calls)
        body = "// Code generated by gocheck. DO NOT EDIT.\n\npackage %s\n\n%s\n" % (name, "\n".join(decls))
        suffix = "_x_test.go" if name.endswith("_test") else ("_test.go" if is_test else ".go")
        write(os.path.join(dest, SHIM_PREFIX + suffix), body)
        if tests:
            wr = "".join('func %s(t *testing.T) { gnoshim%s(gnoshim.TestRealm("%s"), t) }\n' % (n, n, pkgpath)
                         for n in tests)
            tbody = ('// Code generated by gocheck. DO NOT EDIT.\n\npackage %s\n\nimport (\n\t"testing"\n\n'
                     '\tgnoshim "%s"\n)\n\n%s' % (name, SHIM_PKG, wr))
            write(os.path.join(dest, SHIM_PREFIX + "_wrap_%s_test.go" % name), tbody)

    def finish(self):
        shutil.copytree(SHIM_SRC, os.path.join(self.src, "zgnoshim"), dirs_exist_ok=True)
        write(os.path.join(self.src, "go.mod"), "module %s\n\ngo 1.22\n" % MODULE)


def go_env(tmp):
    env = dict(os.environ)
    env.update(GOFLAGS="-mod=mod", GOTOOLCHAIN="local", GOPROXY="off", GOWORK="off",
               GO111MODULE="on", GOCACHE=env.get("GOCACHE") or
               run(["go", "env", "GOCACHE"], env={**os.environ, "GOTOOLCHAIN": "local"}).stdout.strip())
    env["GOLANGCI_LINT_CACHE"] = os.path.join(tmp, "lintcache")
    return env


def find_targets(dirs, mods_repo):
    """Gno packages (module path -> dir) under the given dirs."""
    out = {}
    for d in dirs:
        d = os.path.realpath(d)
        if not os.path.isdir(d):
            die("not a directory: " + d)
        for mod, md in mods_repo.items():
            if md == d or md.startswith(d + os.sep):
                out[mod] = md
    if not out:
        die("no gnomod.toml packages under " + " ".join(dirs))
    return dict(sorted(out.items()))


def rel_orig(path):
    return os.path.relpath(path, os.getcwd())


# ---------------------------------------------------------------- lint ----

def lint(b, targets, tmp, env):
    # One run per package: golangci-lint reports only type errors when any
    # loaded package fails to type-check, which would hide everything else.
    raw = []
    for i, p in enumerate(targets):
        out_json = os.path.join(tmp, "lint-%d.json" % i)
        out_txt = os.path.join(tmp, "lint-%d.txt" % i)
        r = run(["golangci-lint", "run", "--config", CONFIG, "--output.json.path", out_json,
                 "--output.text.path", out_txt, "--show-stats=false",
                 "./" + os.path.relpath(b.pkgs[p], b.src)], cwd=b.src, env=env, check=False)
        if not os.path.exists(out_json) or r.returncode not in (0, 1):
            print(r.stdout, r.stderr, file=sys.stderr)
            if os.path.exists(out_txt):
                print(read(out_txt), file=sys.stderr)
            die("golangci-lint run failed on %s (exit %d)" % (p, r.returncode))
        raw += json.loads(read(out_json) or "{}").get("Issues") or []
    issues = []
    for it in raw:
        pos, linter = it["Pos"], it["FromLinter"]
        rel = os.path.normpath(pos["Filename"])
        if linter in FORMATTERS or rel not in b.origin:
            continue
        mark = b.rewritten.get(rel, {}).get(pos["Line"])
        # Artifacts of the renamed declaration on rewritten lines; lll is
        # re-checked below on the original text.
        if mark and (linter == "lll" or mark != "cross" and (
                linter in ("thelper", "unparam") or
                (linter == "revive" and it["Text"].startswith("var-naming")))):
            continue
        text = re.sub(r"[\w./-]+\.go\b", lambda m: rel_orig(b.origin[m.group(0)]) if m.group(0) in b.origin
                      else m.group(0), it["Text"]).replace(SHIM_PKG + "/", "")
        issues.append((b.origin[rel], pos["Line"], pos["Column"], linter, text))
    target_dirs = set(targets.values())
    for rel, marks in b.rewritten.items():
        orig = b.origin[rel]
        if not marks or os.path.dirname(orig) not in target_dirs:
            continue
        lines = read(orig).splitlines()
        for ln in marks:
            if len(lines[ln - 1]) > LLL_MAX:
                issues.append((orig, ln, 1, "lll", "The line is %d characters long, which exceeds "
                               "the maximum of %d characters." % (len(lines[ln - 1]), LLL_MAX)))
    issues += fmt_issues(b, targets, tmp, env)
    issues.sort()
    counts = collections.Counter(i[3] for i in issues)
    for f, line, col, linter, text in issues:
        print("%s:%d:%d: %s (%s)" % (rel_orig(f), line, col, text, linter))
    print("\n%d issue(s)%s" % (len(issues), "".join(
        "\n  %-14s %d" % (k, v) for k, v in sorted(counts.items()))))
    return 1 if issues else 0


def fmt_issues(b, targets, tmp, env):
    """Run each formatter on untouched .go copies and turn diff hunks into issues."""
    root = os.path.join(tmp, "fmt")
    origin = {}
    for p in targets:
        d = targets[p]
        for f in gno_files(d, True):
            rel = os.path.join(os.path.relpath(d, CONTRACTS), f[:-4] + ".go")
            write(os.path.join(root, rel), read(os.path.join(d, f)))
            origin[rel] = os.path.join(d, f)
    issues = []
    for fm in FORMATTERS:
        cfg = os.path.join(tmp, "fmt-%s.yaml" % fm)
        extra = "  settings:\n    gofmt:\n      simplify: true\n" if fm == "gofmt" else ""
        write(cfg, 'version: "2"\nformatters:\n  enable:\n    - %s\n%s' % (fm, extra))
        p = run(["golangci-lint", "fmt", "--diff", "--config", cfg, "."], cwd=root, env=env, check=False)
        cur = hunk = None
        for line in p.stdout.splitlines():
            if line.startswith("--- "):
                hunk = None
            elif line.startswith("+++ "):
                name = line[4:].split("\t")[0].strip()
                name = re.sub(r"^b/", "", name)
                cur = origin.get(os.path.normpath(os.path.relpath(os.path.join(root, name), root))) \
                    if not os.path.isabs(name) else origin.get(os.path.relpath(name, root))
            elif line.startswith("@@") and cur:
                hunk = [cur, int(re.match(r"@@ -(\d+)", line).group(1)), False]
            elif cur and hunk and not hunk[2]:
                if line[:1] in "-+":
                    hunk[2] = True
                    issues.append((cur, hunk[1], 1, fm, "file is not %s-ed" % fm))
                else:
                    hunk[1] += 1
        if p.returncode not in (0, 1) and not p.stdout:
            die("golangci-lint fmt (%s) failed:\n%s" % (fm, p.stderr))
    return issues


# --------------------------------------------------------------- cover ----

def cover(b, targets, tmp, env, fail_below):
    rc = 0
    rows = []
    for p in targets:
        d = b.pkgs[p]
        rel = "./" + os.path.relpath(d, b.src)
        is_p = p.startswith(MODULE + "/p/")
        if not any(f.endswith("_test.go") and not f.startswith(SHIM_PREFIX) for f in os.listdir(d)):
            print("== %s: no tests" % p)
            rows.append((p, None, "no tests"))
            rc |= 1 if is_p and fail_below else 0
            continue
        prof = os.path.join(tmp, "cover-%d.out" % len(rows))
        t = run(["go", "test", "-count=1", "-covermode=set", "-coverprofile=" + prof, rel],
                cwd=b.src, env=env, check=False)
        if t.returncode != 0:
            print("== %s: TESTS FAILED (go test exit %d)%s" % (p, t.returncode, "" if is_p else " [realm: best-effort]"))
            print(indent(t.stdout + t.stderr))
            rows.append((p, None, "tests failed"))
            if is_p:
                rc = 1
            continue
        total = covered = 0
        for line in read(prof).splitlines()[1:]:
            m = re.match(r"(.+):\S+ (\d+) (\d+)$", line)
            if not m or not mapped(b, m.group(1)):
                continue
            n = int(m.group(2))
            total += n
            covered += n if int(m.group(3)) > 0 else 0
        pct = 100.0 * covered / total if total else 100.0
        fn = run(["go", "tool", "cover", "-func=" + prof], cwd=b.src, env=env).stdout
        print("== %s: %.1f%% of statements (%d/%d)" % (p, pct, covered, total))
        for line in fn.splitlines():
            m = re.match(r"(\S+?):(\d+):\s+(\S+)\s+([\d.]+)%", line)
            if not m or m.group(4) == "100.0":
                continue
            orig = mapped(b, m.group(1))
            if orig:
                name = re.sub(r"^gnoshimInit\d+$", "init", re.sub(r"^gnoshimTest", "Test", m.group(3)))
                print("   %s:%s: %s %s%%" % (rel_orig(orig), m.group(2), name, m.group(4)))
        rows.append((p, pct, ""))
        if is_p and fail_below and pct < 100.0:
            rc = 1
    print("\nsummary:")
    for p, pct, note in rows:
        print("  %-45s %s" % (p, ("%.1f%%" % pct) if pct is not None else note))
    return rc


def mapped(b, gofile):
    """Original .gno path for a profile file name (import path + file), or None."""
    if not gofile.startswith(MODULE + "/"):
        return None
    return b.origin.get(gofile[len(MODULE) + 1:])


def indent(s):
    return "\n".join("    " + x for x in s.strip().splitlines()[-60:])


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("mode", choices=["lint", "cover"])
    ap.add_argument("dirs", nargs="*")
    ap.add_argument("--no-fail", action="store_true", help="cover: do not fail when a p/ package is below 100%%")
    ap.add_argument("--keep", action="store_true", help="keep the temporary Go module and print its path")
    a = ap.parse_args()

    dirs = a.dirs or [os.path.join(CONTRACTS, "p"), os.path.join(CONTRACTS, "r")]
    dirs = [x for x in dirs if os.path.isdir(x) or not a.dirs]
    tmp = tempfile.mkdtemp(prefix="gocheck-")
    try:
        env = go_env(tmp)
        b = Builder(gnoroot(), tmp)
        repo = index_modules(CONTRACTS, skip={"scripts", "node_modules"})
        targets = find_targets([x for x in dirs if os.path.isdir(x)], repo)
        skipped = {}
        for p in list(targets):
            try:
                b.add(p, tests=True)
            except PkgError as e:
                skipped[p] = str(e)
                del targets[p]
        b.finish()
        rc = 0
        if targets:
            rc = lint(b, targets, tmp, env) if a.mode == "lint" else cover(b, targets, tmp, env, not a.no_fail)
        for p, why in skipped.items():
            print("gocheck: SKIPPED %s: %s" % (p, why), file=sys.stderr)
            rc = 1
    finally:
        if a.keep:
            print("gocheck: kept " + tmp, file=sys.stderr)
        else:
            shutil.rmtree(tmp, ignore_errors=True)
    sys.exit(rc)


if __name__ == "__main__":
    main()
