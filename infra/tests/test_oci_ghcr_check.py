"""Exercise the manual marker check with fake GitHub, SSH and Docker."""

import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import textwrap
import unittest
from unittest.mock import patch

WORKFLOW = (Path(__file__).resolve().parents[2] / ".github/workflows/oci-ghcr-check.yml").read_text()
HEADER, FIRST, SECOND = WORKFLOW.split("        run: |\n")
PREFLIGHT = textwrap.dedent(FIRST.split("\n      - name:")[0])
PULL = textwrap.dedent(SECOND)
TOKEN = "ghp_syntheticMarkerToken"
SHA = "a" * 40
CADDY = "ghcr.io/lhsalas/pto-calendar-private-caddy@sha256:bc44a969d60e5ed9a6d4403ac6598ff70ba890038ca3eb0fe7193625f009682c"
NODE = "ghcr.io/lhsalas/pto-calendar-private-node@sha256:dc0199a9a96e7b8324856bee4f2bac54fed4529b0af0c3741305c16882d66c97"


class MarkerCheck(unittest.TestCase):
    def test_manual_approval_only(self):
        self.assertIn("\non:\n  workflow_dispatch:\n\npermissions: {}\n\njobs:", HEADER)
        self.assertIn("environment:\n      name: production\n      deployment: false", HEADER)
        for condition in [
            "github.event_name == 'workflow_dispatch'", "github.repository == 'lhsalas/pto-calendar'",
            "github.repository_id == '1281882910'", "github.actor == 'lhsalas'",
            "github.ref == 'refs/heads/master'", "github.run_attempt == '1'",
            "vars.OCI_PRODUCTION_DEPLOY_ENABLED == 'false'",
        ]:
            self.assertIn(condition, HEADER)
        self.assertNotIn("||", HEADER)
        self.assertEqual(WORKFLOW.count("permissions:"), 1)
        self.assertEqual(WORKFLOW.count("secrets.GHCR_PULL_TOKEN"), 2)
        self.assertNotIn("OCI_SSH_PRIVATE_KEY", HEADER)
        self.assertNotIn("${{", PREFLIGHT + PULL)
        self.assertNotRegex(WORKFLOW, r"uses:|inputs:|continue-on-error|if: always|deploy\.sh|/opt/|\.env\b|git (fetch|checkout)|docker (compose|run|push|build|prune)")

    def check_api(self, *, token=TOKEN, login="lhsalas", scope="read:packages", status=200,
                  expires="2099-01-01 10:00:00 UTC", visibility="private", caddy_id=18028925,
                  node_id=18029179, tip=SHA, event_sha=SHA):
        payloads = {
            "/user": {"login": login},
            "/users/lhsalas/packages/container/pto-calendar-private-caddy": {
                "name": "pto-calendar-private-caddy", "id": caddy_id, "visibility": visibility,
            },
            "/users/lhsalas/packages/container/pto-calendar-private-node": {
                "name": "pto-calendar-private-node", "id": node_id, "visibility": "private",
            },
            "/repos/lhsalas/pto-calendar/git/ref/heads/master": {"object": {"sha": tip}},
        }
        env = {"GHCR_PULL_TOKEN": token, "WORKFLOW_SHA": SHA, "GITHUB_SHA": event_sha}
        with patch.dict(os.environ, env, clear=True), patch("http.client.HTTPSConnection") as https:
            def request(method, path, *, headers):
                self.assertEqual(method, "GET")
                self.assertEqual(headers["Authorization"], "Bearer " + token)
                response = io.BytesIO(json.dumps(payloads.pop(path)).encode())
                response.headers = {"X-OAuth-Scopes": scope, "GitHub-Authentication-Token-Expiration": expires}
                response.status = status
                https.return_value.getresponse.return_value = response
            https.return_value.request.side_effect = request
            exec(PREFLIGHT, {})
            self.assertFalse(payloads)
            for call in https.call_args_list:
                self.assertEqual(call.args, ("api.github.com",))

    def test_private_packages(self):
        self.check_api()
        self.check_api(expires="2099-01-01 10:00:00 -0500")
        self.check_api(expires="2099-01-01 10:00:00 +01:00")
        self.check_api(expires="2099-01-01T10:00:00Z")

    def test_preflight_rejections(self):
        for changes, reason in [
            ({"token": "github_pat_synthetic"}, "classic"),
            ({"status": 403}, "access check failed"),
            ({"login": "other"}, "owner"),
            ({"scope": "read:packages, repo"}, "only read:packages"),
            ({"expires": ""}, "expiration"),
            ({"expires": "invalid"}, "expiration"),
            ({"expires": "2099-01-01 10:00:00"}, "expiration"),
            ({"expires": "2022-12-01 00:00:00 UTC"}, "expiration"),
            ({"visibility": "public"}, "visibility"),
            ({"caddy_id": 123}, "identity"),
            ({"node_id": 123}, "identity"),
            ({"tip": "b" * 40}, "Master moved"),
            ({"event_sha": "b" * 40}, "Master moved"),
        ]:
            with self.subTest(changes=changes), self.assertRaisesRegex(SystemExit, reason):
                self.check_api(**changes)

    def exercise(self, failure="", **overrides):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            log = root / "trace"
            log.touch()

            def stub(name, body):
                path = root / name
                path.write_text("""#!/bin/bash
set -eu
[[ -z "${GHCR_PULL_TOKEN-}${OCI_SSH_PRIVATE_KEY-}${pull_token-}${key-}" ]]
echo "${0##*/} $*" >> "$HOME/trace"
""" + body + "\n")
                path.chmod(0o700)

            stub("ssh-agent", "exit 0")
            stub("ssh-add", '[[ $(cat) == test-key ]]')
            stub("ssh", """
[[ $1 == -T && $* == *StrictHostKeyChecking=yes* && $* == *deploy@192.0.2.1* ]]
[[ $(cat "$HOME/.ssh/known_hosts") == pinned ]]
exec bash -c "${!#}"
""")
            stub("docker", """
[[ $DOCKER_CONFIG == /dev/shm/pto-ghcr-check.* && $(stat -c %a "$DOCKER_CONFIG") == 700 ]]
echo "$DOCKER_CONFIG" > "$HOME/config-path"
if [[ $1 == login ]]; then
  [[ $* == 'login ghcr.io --username lhsalas --password-stdin' ]]
  [[ $(cat "$DOCKER_CONFIG/config.json") == '{"auths":{"ghcr.io":{}}}' ]]
  [[ $(cat) == ghp_syntheticMarkerToken ]]
  echo logged-in >"$DOCKER_CONFIG/config.json"
else
  [[ -z $(cat) && $(cat "$DOCKER_CONFIG/config.json") == logged-in ]]
fi
if [[ $* == "$FAIL" ]]; then exit 23; fi
if [[ $1 == pull && -n ${INTERRUPT-} ]]; then kill -s "$INTERRUPT" "$PPID"; fi
case "$1" in
  login|manifest|pull) ;;
  image)
    case "${!#}" in
      *private-caddy@*) echo 'linux/arm64 sha256:2799eb9a7ef01e8bfe2bbd448bc7f67d21ed13de966d06616bdbb2254a729db6' ;;
      *private-node@*) echo "${PLATFORM-linux/arm64} sha256:${ID-b5df16f260c64e16ec456757d7f9e3157c422bfc84144a6f28bd7d08bb8f795f}" ;;
      *) exit 24 ;;
    esac ;;
  *) exit 25 ;;
esac
""")
            env = dict(PATH=folder + ":/usr/bin:/bin", HOME=folder, FAIL=failure, GHCR_PULL_TOKEN=TOKEN,
                       OCI_DEPLOY_USER="deploy", OCI_SSH_HOST="192.0.2.1", OCI_KNOWN_HOSTS="pinned",
                       OCI_SSH_PRIVATE_KEY="test-key")
            env.update(overrides)
            run = subprocess.run(["bash", "-c", PULL], env=env, cwd=root, capture_output=True, text=True, timeout=10)
            trace = log.read_text()
            for secret in (TOKEN, "test-key"):
                self.assertNotIn(secret, trace + run.stdout + run.stderr)
            self.assertFalse((root / ".docker").exists())
            receipt = root / "config-path"
            if receipt.exists():
                self.assertFalse(Path(receipt.read_text().strip()).exists())
            return run, trace

    def test_arm64_pulls(self):
        run, trace = self.exercise()
        self.assertEqual(run.returncode, 0, run.stderr)
        commands = [line for line in trace.splitlines() if line.startswith("docker ")]
        expected = ["docker login ghcr.io --username lhsalas --password-stdin"]
        for ref in (CADDY, NODE):
            expected.extend([f"docker manifest inspect {ref}", f"docker pull --platform linux/arm64 {ref}",
                             "docker image inspect --format {{.Os}}/{{.Architecture}} {{.Id}} " + ref])
        self.assertEqual(commands, expected)
        self.assertIn("Verified private node ARM64 marker.", run.stdout)

    def test_interrupted_pull_removes_credentials(self):
        for signal in ("PIPE", "TERM"):
            with self.subTest(signal=signal):
                run, trace = self.exercise(INTERRUPT=signal)
                self.assertEqual(run.returncode, 1)
                self.assertIn("docker pull --platform linux/arm64 " + CADDY, trace.splitlines())
                self.assertNotIn("\ndocker image inspect ", trace)
                self.assertNotIn("Verified private", run.stdout)

    def test_fail_closed(self):
        for changes in [
            {"GHCR_PULL_TOKEN": ""}, {"OCI_SSH_HOST": "-option"}, {"OCI_DEPLOY_USER": "root"},
            {"failure": "login ghcr.io --username lhsalas --password-stdin"},
            {"failure": "manifest inspect " + CADDY}, {"failure": "pull --platform linux/arm64 " + NODE},
            {"ID": "0" * 64}, {"PLATFORM": "linux/amd64"},
        ]:
            with self.subTest(changes=changes):
                run, trace = self.exercise(**changes)
                self.assertNotEqual(run.returncode, 0)
                self.assertNotIn("Verified private node", run.stdout)
                if any(key.startswith(("OCI_", "GHCR_")) for key in changes):
                    self.assertNotIn("ssh -T", trace)


if __name__ == "__main__":
    unittest.main()
