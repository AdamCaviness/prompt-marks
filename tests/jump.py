"""Exercise the actual fullscreen CLI against an offline, disposable transcript."""

import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import tempfile
import time
import uuid

PLUGIN = Path(__file__).resolve().parents[1]
SESSION = str(uuid.uuid4())


def transcript(project, config):
    directory = config / "projects" / re.sub(r"[^a-zA-Z0-9]", "-", str(project))
    directory.mkdir(parents=True)
    parent = None
    with (directory / f"{SESSION}.jsonl").open("w") as file:
        for i in range(1, 51):
            # The last answer fills more than the CLI's whole render window.
            size = 155 if i == 50 else 38
            reply = "\n".join(f"Answer {i:02} line {j:03}" for j in range(1, size + 1))
            for role in ("user", "assistant"):
                uid = str(uuid.uuid4())
                row = dict(type=role, uuid=uid, parentUuid=parent, sessionId=SESSION,
                           cwd=str(project), isSidechain=False, userType="external",
                           timestamp=f"2026-01-01T00:{i:02}:00.000Z")
                if role == "user":
                    row.update(origin={"kind": "human"}, promptSource="typed",
                               message=dict(role=role, content=f"Question {i:02}"))
                else:
                    row.update(message=dict(role=role, type="message", id=f"msg_{i}",
                                            model="claude-sonnet-4-6", stop_reason="end_turn",
                                            content=[dict(type="text", text=reply)]))
                file.write(json.dumps(row) + "\n")
                parent = uid


def run(root):
    project = root / "project"
    project.mkdir()
    config = root / "config"
    transcript(project, config)
    key = "sk-ant-offline"
    (config / ".claude.json").write_text(json.dumps(dict(
        hasCompletedOnboarding=True, theme="dark",
        customApiKeyResponses={"approved": [key], "rejected": []},
        projects={str(project): {"hasTrustDialogAccepted": True}},
    )))
    (config / "settings.json").write_text(json.dumps({"tui": "fullscreen"}))
    env = dict(os.environ, CLAUDE_CONFIG_DIR=str(config), ANTHROPIC_API_KEY=key,
               ANTHROPIC_BASE_URL="http://127.0.0.1:1", DISABLE_AUTOUPDATER="1",
               CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1")

    def tmux(*args):
        return subprocess.check_output(
            ["tmux", "-L", f"jump-{SESSION}", "-f", "/dev/null", *args],
            cwd=project, env=env, text=True,
        )

    log = root / "debug.log"

    def wait_for(label, timeout=5, startup=False):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            screen = tmux("capture-pane", "-p")
            # The transcript can appear before the mod has registered its shortcuts.
            if label in screen and (not startup or (
                log.exists() and "prompt-marks@inline session.start settled" in log.read_text()
            )):
                return
            time.sleep(0.05)
        raise AssertionError(f"Expected {label!r} on screen\n{screen}")

    cmd = ["claude", "--plugin-dir", str(PLUGIN), "--resume", SESSION,
           "--debug-file", str(log), "--tools", "", "--strict-mcp-config"]
    tmux("new-session", "-d", "-x", "104", "-y", "26", shlex.join(cmd))
    try:
        wait_for("Answer 50 line 155", timeout=20, startup=True)
        # Check the answer itself. A sticky prompt at the top can name a different turn.
        for key, targets in [("M-Up", range(50, 0, -1)), ("M-Down", range(2, 51))]:
            for i in targets:
                tmux("send-keys", key)
                wait_for(f"Answer {i:02} line 001")
        print("Reached all 50 prompts in both directions")
    finally:
        # Let Claude finish writing its session files before removing the directory.
        tmux("send-keys", "/exit", "Enter")
        for _ in range(50):
            time.sleep(0.1)
            if subprocess.call(["tmux", "-L", f"jump-{SESSION}", "has-session"],
                               stderr=subprocess.DEVNULL):
                break
        else:
            tmux("kill-server")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        run(Path(tmp).resolve())
