"""The frontend nginx's Content-Security-Policy per optional Google service (run by scripts/lint.sh).

    python3 -m unittest discover -s scripts -p 'test_*.py' -v

infra/docker-entrypoint.d/15-yeh-edge.envsh chooses the CSP additions from
whether RECAPTCHA_SITE_KEY and GA_MEASUREMENT_ID are set, the stock entrypoint
renders them into infra/templates/20-security.conf.template, and
infra/nginx.conf appends them to its policy. This renders the policy the same
way for each configuration: unchanged when both services are off, and exactly
each enabled service's origins otherwise.
"""

from __future__ import annotations

import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ENVSH = ROOT / "infra" / "docker-entrypoint.d" / "15-yeh-edge.envsh"
TEMPLATE = ROOT / "infra" / "templates" / "20-security.conf.template"
NGINX_CONF = ROOT / "infra" / "nginx.conf"

EXTRAS = ("NGINX_CSP_SCRIPT_EXTRA", "NGINX_CSP_CONNECT_EXTRA", "NGINX_CSP_FRAME_EXTRA")
RECAPTCHA = {
    "script-src": ["https://www.google.com/recaptcha/", "https://www.gstatic.com/recaptcha/"],
    "connect-src": ["https://www.google.com/recaptcha/"],
    "frame-src": ["https://www.google.com/recaptcha/", "https://recaptcha.google.com/recaptcha/"],
}
ANALYTICS = {
    "script-src": ["https://www.googletagmanager.com"],
    "connect-src": ["https://www.googletagmanager.com", "https://*.google-analytics.com", "https://*.analytics.google.com"],
}


def entrypoint_values(env: dict[str, str]) -> dict[str, str]:
    """The NGINX_CSP_* values 15-yeh-edge.envsh exports with `env` (sourced by sh, as the image does)."""
    printed = " ".join('"$' + name + '"' for name in EXTRAS)
    with tempfile.TemporaryDirectory() as conf_dir:
        clean = {key: value for key, value in os.environ.items() if not key.startswith(("NGINX_", "RECAPTCHA_", "GA_"))}
        result = subprocess.run(
            ["sh", "-c", '. "$1" >/dev/null && printf "%s\\n" ' + printed, "sh", str(ENVSH)],
            env={**clean, "NGINX_ENVSUBST_OUTPUT_DIR": conf_dir, **env},
            capture_output=True,
            text=True,
            check=True,
        )
    return dict(zip(EXTRAS, result.stdout.split("\n")[: len(EXTRAS)]))


def rendered_policy(env: dict[str, str]) -> str:
    """The Content-Security-Policy header nginx sends with `env`."""
    values = entrypoint_values(env)
    template = TEMPLATE.read_text()
    for name, value in values.items():
        template = template.replace("${" + name + "}", value)
    maps = dict(re.findall(r'map \$host \$(yeh_csp_\w+) \{\s*default "([^"]*)";', template))
    policy = re.search(r'add_header Content-Security-Policy "([^"]*)" always;', NGINX_CONF.read_text()).group(1)
    for name in re.findall(r"\$\{(\w+)\}", policy):
        policy = policy.replace("${" + name + "}", maps[name])
    return policy


def directives(policy: str) -> dict[str, list[str]]:
    parsed = {}
    for directive in filter(None, (part.strip() for part in policy.split(";"))):
        name, *sources = directive.split()
        parsed[name] = sources
    return parsed


class ContentSecurityPolicyTest(unittest.TestCase):
    def setUp(self) -> None:
        self.base = directives(rendered_policy({}))

    def test_off_by_default_nothing_of_google(self) -> None:
        policy = rendered_policy({"RECAPTCHA_SITE_KEY": "", "GA_MEASUREMENT_ID": ""})
        self.assertNotIn("google", policy)
        self.assertNotIn("$", policy)
        self.assertEqual(directives(policy), self.base)
        self.assertEqual(self.base["script-src"], ["'self'", "https://www.youtube.com"])
        self.assertEqual(self.base["connect-src"], ["'self'"])
        self.assertEqual(self.base["frame-src"], ["https://www.youtube-nocookie.com", "https://www.youtube.com"])

    def assert_adds(self, env: dict[str, str], *services: dict[str, list[str]]) -> None:
        policy = directives(rendered_policy(env))
        expected = {name: list(sources) for name, sources in self.base.items()}
        for service in services:
            for name, sources in service.items():
                expected[name] = expected[name] + sources
        self.assertEqual(policy, expected)

    def test_recaptcha_adds_exactly_its_origins(self) -> None:
        self.assert_adds({"RECAPTCHA_SITE_KEY": "test-recaptcha-site-key-000000000000"}, RECAPTCHA)

    def test_analytics_adds_exactly_its_origins(self) -> None:
        self.assert_adds({"GA_MEASUREMENT_ID": "G-TEST000000"}, ANALYTICS)

    def test_both(self) -> None:
        self.assert_adds({"RECAPTCHA_SITE_KEY": "test-recaptcha-site-key-000000000000", "GA_MEASUREMENT_ID": "G-TEST000000"}, RECAPTCHA, ANALYTICS)

    def test_the_values_never_reach_the_configuration(self) -> None:
        values = entrypoint_values({"RECAPTCHA_SITE_KEY": '"; evil', "GA_MEASUREMENT_ID": "G-INJECT\"; x"})
        self.assertNotIn("evil", "".join(values.values()))
        self.assertNotIn("INJECT", "".join(values.values()))


if __name__ == "__main__":
    unittest.main()
