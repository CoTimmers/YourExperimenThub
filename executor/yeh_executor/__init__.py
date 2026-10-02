"""YourExperimenThub executor: runs researcher Python projects in isolated
Docker sandboxes (gVisor by default) and builds their environments.

Modules:
  config      — environment-driven configuration with bounded defaults
  validation  — request/file/requirements rules (P1, P3, P4)
  dockercli   — the only place that talks to Docker (argument lists, no shell)
  protocol    — strict parsing of the in-sandbox agent's responses
  sandbox     — one sandbox container + the warm pool + validation runs
  tarclean    — sanitizing re-pack of an environment overlay tar stream
  builds      — environment builds and env image bookkeeping
  service     — the operations behind the HTTP routes + startup checks
  httpserver  — stdlib HTTP layer (auth, body caps, routing, error envelope)
"""

__version__ = "1.0.0"
