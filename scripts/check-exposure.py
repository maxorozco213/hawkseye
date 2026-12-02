#!/usr/bin/env python3
"""Check committed trees and commit metadata without printing matched text."""

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path, PurePosixPath


def git(*args):
    return subprocess.check_output(["git", *args])


def commit_id(ref):
    return git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}").decode().strip()


def private_path(path):
    parts = path.lower().split("/")
    name = parts[-1]
    if any(part in {"superpowers", ".superpowers", ".agents", ".codex", ".local",
                    ".aws", ".ssh", "imports"} for part in parts):
        return True
    if re.match(r"^\.env(?:$|[.~-])", name) and not name.endswith((".example", ".template")):
        return True
    return (name in {"album-access.json", "photo-sync.conf", "secret_file.txt",
                     "id_rsa", "id_ed25519", ".netrc", ".npmrc.local"}
            or path.startswith(("photos/", "frontend/src/content/", "backend/tmp/")))


EMAIL = re.compile(rb"(?<![\w.+%-])[\w.+%-]+@(?:[\w-]+\.)+[A-Za-z]{2,}\b")
PERSONAL_PATH = re.compile(rb"(?i)(?:/(?:home|Users)/|[A-Z]:[\\/]Users[\\/])([\w.-]+)")
# Network addresses used as endpoints, including private IPv4 literals in configuration.
PRIVATE_IP = re.compile(rb"(?<![\w.])(?:10\.\d+|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}(?![\w.])")
PROD_SETTING = re.compile(rb"(?m)^\s*(?:[A-Z_]*(?:PASSWORD|SECRET|TOKEN|ACCESS_KEY|API_KEY|SECRET_KEY)):\s*([^\r\n]*)")


SSH_TARGET = re.compile(
    rb"(?:\bssh\s+|\b(?:LOCAL_PUBLISH_SSH_TARGET|SSH_TARGET)\s*[:=]+[-\s]*[\x22\x27]?)"
    rb"([\w.-]+@[\w.-]+)"
)


def local_denylist():
    """Literal strings from the clone's untracked .git/info/exposure-denylist.

    Use it for values only you know, such as hostnames or real names. It lives
    inside .git, so the list itself can never be committed. One entry per line;
    blank lines and lines starting with # are ignored; matching ignores case.
    """
    try:
        path = git("rev-parse", "--git-path", "info/exposure-denylist").decode().strip()
        with open(path, "rb") as source:
            lines = source.read().splitlines()
    except (OSError, subprocess.CalledProcessError):
        return ()
    return tuple(line.strip().lower() for line in lines
                 if line.strip() and not line.lstrip().startswith(b"#"))


DENYLIST = local_denylist()


# AI tool attribution added to commit messages, such as Claude Code's trailers.
AI_ATTRIBUTION = re.compile(
    rb"(?im)^\s*co-authored-by:[^\n]*(?:claude|anthropic)"
    rb"|generated with \[?claude"
    rb"|^\s*claude-session:"
)


def public_email(address):
    user, _, domain = address.lower().rpartition(b"@")
    return (domain in {b"users.noreply.github.com", b"example.invalid", b"example.org",
                       b"example.net", b"example.com"}
            or (domain == b"github.com" and user in {b"noreply", b"git"}))


def inspect_text(data, report):
    if any(not public_email(email) for email in EMAIL.findall(data)):
        report("personal or unrecognized email")
    if any(user != b"deploy-user" for user in PERSONAL_PATH.findall(data)):
        report("user-specific home directory")
    if any(target not in {b"deploy@portfolio-host", b"deploy@fixture", b"publisher@photos"}
           for target in SSH_TARGET.findall(data)):
        report("literal SSH deployment target")
    if PRIVATE_IP.search(data):
        report("private network address")
    if DENYLIST and any(entry in data.lower() for entry in DENYLIST):
        report("entry from local exposure denylist")


def inspect_blob(path, data, report):
    if data.startswith((b"\xff\xd8", b"\x89PNG", b"RIFF")) and any(
            marker in data for marker in (b"Exif\0\0", b"eXIf", b"EXIF", b"exif:GPS")):
        report("image with embedded EXIF metadata")
    if b"\x00" in data[:8192]:
        return
    inspect_text(data, report)
    if path == "docker-compose.prod.yml":
        for setting in PROD_SETTING.findall(data):
            if not re.fullmatch(rb'\$\{[A-Z_]+:\?[^}]*\}', setting.strip()):
                report("production credential must come from a required environment variable")
    if path == "infra/garage/garage.toml" and re.search(
            rb"(?m)^\s*(?:rpc_secret|admin_token|metrics_token)\s*=", data):
        report("embedded Garage credential")


def ident_email(variable):
    ident = git("var", variable).strip()
    return ident[ident.rfind(b"<") + 1:ident.rfind(b">")]


def tree_entries(treeish):
    return {tuple(entry.split(b"\t", 1)) for entry in git("ls-tree", "-r", "-z", treeish).split(b"\0") if entry}


def staged_scan(directory, message_file):
    """Check what the next commit would contain: the index, identity, and optional message."""
    if message_file:
        # Without comment lines, the message file holds exactly the text Git will commit.
        with open(message_file, "rb") as source:
            message = subprocess.run(["git", "stripspace", "--strip-comments"], stdin=source,
                                     stdout=subprocess.PIPE, check=True).stdout
        return scan([("message", None, None, message)], set(), directory)
    tree = git("write-tree").decode().strip()
    emails = (ident_email("GIT_AUTHOR_IDENT"), ident_email("GIT_COMMITTER_IDENT"))
    # Entries already committed in HEAD were checked when they were committed or pushed.
    has_head = subprocess.run(["git", "rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
                              stdout=subprocess.DEVNULL).returncode == 0
    known = tree_entries("HEAD") if has_head else set()
    return scan([("staged", tree, emails, None)], known, directory)


def history_scan(head, base, snapshot, directory):
    if not snapshot and git("rev-parse", "--is-shallow-repository").strip() == b"true":
        print("Fetch the full history before checking outgoing commits.", file=sys.stderr)
        return False
    revision = f"{base}..{head}" if base else head
    commits = [head] if snapshot else git("rev-list", revision).decode().splitlines()
    targets = []
    for commit in commits:
        author, committer, message = git("show", "-s", "--format=%ae%x00%ce%x00%B", commit).split(b"\0", 2)
        targets.append((commit, commit, (author, committer), message))
    return scan(targets, set(), directory)


def scan(targets, known, directory):
    """targets: (label, tree-ish or None, identity emails or None, message or None)."""
    if not targets:
        return True
    issues = set()
    blobs = {}
    paths = {}
    inspected = set()
    for commit, treeish, emails, message in targets:
        if emails and not all(public_email(email) for email in emails):
            issues.add((commit[:12], "commit identity", "use a public noreply email"))
        if message is not None:
            inspect_text(message, lambda issue: issues.add((commit[:12], "commit message", issue)))
            # Only the pending message: commits already made keep their attribution.
            if commit == "message" and AI_ATTRIBUTION.search(message):
                issues.add((commit, "commit message", "AI tool attribution"))
            (directory / commit).write_bytes(message)
        if treeish is None:
            continue
        for entry in git("ls-tree", "-r", "-z", treeish).split(b"\0"):
            if not entry or tuple(entry.split(b"\t", 1)) in known:
                continue
            info, raw_path = entry.split(b"\t", 1)
            _, kind, raw_oid = info.split()
            path = os.fsdecode(raw_path)
            oid = raw_oid.decode()
            if (path, oid) in inspected:
                continue
            inspected.add((path, oid))
            def report(issue):
                issues.add((commit[:12], oid[:12], issue))
            if private_path(path):
                report("private file or directory")
            inspect_text(raw_path, report)
            if kind != b"blob":
                continue
            paths.setdefault(oid, set()).add(path)
            payload = directory / oid
            if oid not in blobs:
                payload.write_bytes(git("cat-file", "blob", oid))
                blobs[oid] = commit[:12]
            inspect_blob(path, payload.read_bytes(), report)

    # Raw scanner output can include credentials. Only emit detector and Git object IDs.
    result = subprocess.run(["trufflehog", "filesystem", str(directory), "--json",
                             "--no-update", "--no-verification", "--fail", "--fail-on-scan-errors"],
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    if result.returncode not in (0, 183):
        print(f"TruffleHog scan failed (exit {result.returncode}).", file=sys.stderr)
        return False
    for line in result.stdout.splitlines():
        finding = json.loads(line)
        filename = PurePosixPath(finding["SourceMetadata"]["Data"]["Filesystem"]["file"]).name
        detector = finding["DetectorName"]
        # The scanner matches one development DSN used by the Garage adapter.
        # Scope the exception to the exact detector, value, and sole path.
        if (detector == "Postgres"
                and paths.get(filename) == {"backend/internal/adapters/storage/garage/config.go"}
                and hashlib.sha256(finding["Raw"].encode()).hexdigest()
                == "8e7ec6cdf45f11005fdfd14fe332f177ab2606bed7e159a0345862e279672144"):
            continue
        issues.add((blobs.get(filename, filename[:12]), filename[:12], f"TruffleHog: {detector}"))
    for location in sorted(issues):
        print(*location, sep="  ")
    if issues or (result.returncode and not result.stdout.strip()):
        return False
    print(f"Exposure check passed ({len(targets)} {'target' if len(targets) == 1 else 'targets'}, {len(blobs)} distinct file contents).")
    return True


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--head", default="HEAD")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--base", help="exclude history already reachable from this commit")
    mode.add_argument("--snapshot", action="store_true", help="check only the selected commit")
    mode.add_argument("--staged", action="store_true",
                      help="check staged changes and the configured identity (pre-commit)")
    mode.add_argument("--message", metavar="FILE", help="check a pending commit message (commit-msg)")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="exposure-check-") as temp:
        try:
            if args.staged or args.message:
                passed = staged_scan(Path(temp), args.message)
            else:
                passed = history_scan(commit_id(args.head), commit_id(args.base) if args.base else None,
                                      args.snapshot, Path(temp))
        except FileNotFoundError as error:
            parser.exit(2, f"Required executable unavailable: {error.filename}\n")
    sys.exit(0 if passed else 1)
