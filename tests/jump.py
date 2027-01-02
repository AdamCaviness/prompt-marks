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


def transcript(project, config, compacted):
    directory = config / "projects" / re.sub(r"[^a-zA-Z0-9]", "-", str(project))
    directory.mkdir(parents=True)
    path = directory / f"{SESSION}.jsonl"
    parent = None
    count = 10 if compacted else 50
    with path.open("w") as file:
        def store(kind, **fields):
            nonlocal parent
            row = dict(parentUuid=parent, isSidechain=False, type=kind, uuid=str(uuid.uuid4()),
                       sessionId=SESSION, cwd=str(project), userType="external",
                       timestamp=f"2026-01-01T00:{i:02}:00.000Z")
            row.update(fields)
            file.write(json.dumps(row, separators=(",", ":")) + "\n")
            parent = row["uuid"]
            return parent

        def answer(label, block, stop="end_turn"):
            return store("assistant", message=dict(role="assistant", type="message", id=f"msg_{label}",
                         model="claude-sonnet-4-6", stop_reason=stop, content=[block]))

        for i in range(1, count + 1):
            # Older conversations have no origin stamp on the prompt.
            stamp = {} if i == 3 else dict(origin={"kind": "human"}, promptSource="typed")
            question = f"Question {i:02}"
            if i in (2, 5, 6, 9):
                # A message sent during a turn is a delivery, absent from session.messages.
                # Claude scrolls to the attachment UUID. Both other IDs are different.
                prompt = [dict(type="text", text=question)] if i == 6 else question
                store("attachment", attachment=dict(type="queued_command", origin={"kind": "human"},
                      prompt=prompt, commandMode="prompt", humanTurn=True,
                      source_uuid=str(uuid.uuid4()), delivery_id=str(uuid.uuid4())))
            else:
                store("user", message=dict(role="user", content=question), **stamp)
            if i == 5:
                # Two inputs can arrive together, without a response between them.
                continue
            if compacted:
                # Enough tool traffic to separate a prompt from its answer across lazy loads.
                for j in range(110 if i == 4 else 60):
                    if i == 4 and j % 5 == 0:
                        answer(f"note_{j}", dict(type="text", text=f"Working on {i:02}, step {j:03}"))
                    uid = f"tool_{i}_{j}"
                    answer(uid, dict(type="tool_use", name="Read", id=uid,
                                     input={"file_path": f"/tmp/fixture-{j}"}), "tool_use")
                    store("user", message=dict(role="user", content=[
                        dict(type="tool_result", tool_use_id=uid, content="synthetic" * 850)]))

            size = 155 if i == count else (110 if compacted else 38)
            reply = "\n".join(f"Answer {i:02} line {j:03}" for j in range(1, size + 1))
            last = answer(i, dict(type="text", text=reply))
            if compacted and i % 2 == 0:
                summary = str(uuid.uuid4())
                store("system", subtype="compact_boundary", parentUuid=None, logicalParentUuid=last,
                      content="Conversation compacted", level="info", compactMetadata=dict(
                          trigger="auto", preTokens=190000, postTokens=2000,
                          preservedSegment=dict(headUuid=last, tailUuid=last, anchorUuid=summary),
                          preservedMessages=dict(anchorUuid=summary, uuids=[last], allUuids=[last])))
                # Claude uses the saved transcript reference to page older turns back into view.
                text = ("This session is being continued from a previous conversation that ran out of context."
                        "\n\nSummary: test conversation\n\nIf you need specific details from before compaction "
                        "(like exact code snippets, error messages, or content you generated), "
                        f"read the full transcript at: {path}\n\n")
                store("user", uuid=summary, isCompactSummary=True, isVisibleInTranscriptOnly=True,
                      message=dict(role="user", content=text))
        if compacted:
            for name in ("plugin", "reload-plugins"):
                store("user", rowSource="local", message=dict(role="user", content=(
                    f"<command-name>/{name}</command-name>\n<command-message>{name}</command-message>"
                    "\n<command-args></command-args>")))
                store("user", rowSource="local", message=dict(role="user", content=(
                    "<local-command-stdout>Command complete</local-command-stdout>")))
    return count


def run(root, compacted):
    project = root / "project"
    project.mkdir()
    config = root / "config"
    count = transcript(project, config, compacted)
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

    def wait_for(*label, timeout=5, startup=False, prompt=None):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            screen = tmux("capture-pane", "-p")
            # The transcript can appear before the mod has registered its shortcuts.
            # A sticky header on the first line may still show a previous prompt.
            top = re.search(r"Question \d+", "\n".join(screen.splitlines()[1:5]))
            if (prompt is None or top and top[0] == prompt) and all(part in screen for part in label) and (not startup or (
                log.exists() and "prompt-marks@inline session.start settled" in log.read_text()
            )):
                return
            time.sleep(0.05)
        raise AssertionError(f"Expected {prompt!r} at top and {label!r} on screen\n{screen}")

    cmd = ["claude", "--plugin-dir", str(PLUGIN), "--resume", SESSION,
           "--debug-file", str(log), "--tools", "", "--strict-mcp-config"]
    width, height = ("122", "67") if compacted else ("104", "26")
    tmux("new-session", "-d", "-x", width, "-y", height, shlex.join(cmd))
    try:
        wait_for(f"Answer {count:02} line 155", timeout=20, startup=True)
        # Require the actual prompt and the beginning of its turn on every press.
        for key, targets in [("M-Up", range(count, 0, -1)), ("M-Down", range(2, count + 1))]:
            for i in targets:
                tmux("send-keys", key)
                first = "Working on 04, step 000" if compacted and i == 4 else f"Answer {i:02} line 001"
                wait_for("Question 06" if i == 5 else first, prompt=f"Question {i:02}")
        print(f"Reached all {count} prompts in both directions, {compacted=}")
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
    for compacted in (True, False):
        with tempfile.TemporaryDirectory() as tmp:
            run(Path(tmp).resolve(), compacted)
