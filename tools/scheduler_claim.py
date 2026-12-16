"""One atomic claim per logical Apps Script request. No bot state access."""
import hashlib
import os
import re
import subprocess
import sys

REF = "refs/heads/scheduler-receipts"


def git(*args, data=""):
    return subprocess.run(
        ["git", *args], input=data.encode(), capture_output=True,
        check=True, timeout=30
    ).stdout.decode().strip()


def claim(request, remote="origin"):
    if not request:
        return True  # Existing manual workflow, subject to normal persistence gate
    if not re.fullmatch(r"[A-Za-z0-9-]{8,80}", request):
        raise ValueError("Invalid request")
    key = hashlib.sha256(request.encode()).hexdigest()
    tip = git("ls-remote", "--refs", remote, REF)
    parents = []
    entries = []
    if tip:
        git("fetch", "--no-tags", "--depth=1", remote, REF)
        parent = git("rev-parse", "FETCH_HEAD")
        parents = ["-p", parent]
        entries = git("ls-tree", parent).splitlines()
        if not entries or any(not re.fullmatch(r"100644 blob [0-9a-f]{40}\t[0-9a-f]{64}", e) for e in entries):
            raise ValueError("Unexpected receipt tree")
        if any(e.endswith("\t" + key) for e in entries):
            return False
    blob = git("hash-object", "-w", "--stdin", data=os.environ.get("GITHUB_RUN_ID", "test"))
    entries.append(f"100644 blob {blob}\t{key}")
    tree = git("mktree", data="\n".join(entries) + "\n")
    commit = git("-c", "user.name=bot", "-c", "user.email=bot@users.noreply.github.com",
                 "commit-tree", tree, *parents, "-m", "Scheduler receipt")
    git("push", remote, commit + ":" + REF)
    # A concurrent identical push could report "up to date"; require unique run IDs.
    return True


if __name__ == "__main__":
    if not claim(os.environ["REQUEST_ID"]):
        print("Duplicate request blocked before processing")
        sys.exit(1)
