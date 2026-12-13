# yeh executor — runs researcher projects in Docker sandboxes and builds their
# environments. Standard-library Python plus the static docker CLI.
#
# Build context: this directory, plus the sandbox/ directory as a named
# context (it is bundled so the executor can build the base image itself):
#   docker build -t yeh-executor --build-context sandbox=./sandbox executor/
# docker-compose.executor.yml passes it via `additional_contexts`.
#
# Base images are pinned by digest (tag kept for readability); Dependabot
# proposes updates (CONTRIBUTING.md "Dependencies and pins").

# Static docker CLI, pinned. A named stage (not `COPY --from=<image>`) so the
# pin is an ordinary FROM line that Dependabot updates.
FROM docker:29.10.2-cli@sha256:7033d6e9290fd5ef08d3844decb87257ec87670a62865d5be57f8fa10bbb3a08 AS docker-cli

FROM python:3.12.16-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016

# Apply distribution security fixes published after the pinned base build.
RUN apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*

# The executor talks to the daemon through the mounted /var/run/docker.sock —
# see README.md "Security model": this makes the executor the most privileged
# component of the stack.
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HOST=0.0.0.0 \
    PORT=7020 \
    EXECUTOR_SANDBOX_DIR=/app/sandbox \
    EXECUTOR_SCRATCH_DIR=/scratch \
    # buildx/BuildKit CLI state must be writable; /tmp is a tmpfs at run time.
    DOCKER_CONFIG=/tmp/docker-config

RUN useradd --no-log-init --create-home --uid 10002 --shell /usr/sbin/nologin executor \
    && mkdir -p /app /scratch && chown executor:executor /scratch

COPY main.py /app/main.py
COPY yeh_executor /app/yeh_executor
# The sandbox build context (Dockerfile, hash-locked requirements, agent, SDK).
COPY --from=sandbox / /app/sandbox
RUN python -m compileall -q /app/yeh_executor

USER 10002:10002
WORKDIR /app
EXPOSE 7020

CMD ["python", "/app/main.py"]
