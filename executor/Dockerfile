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
FROM docker:29.8.1-cli@sha256:018edbc908e08fcc9dbf029c812c34251e9b4719e6f71ca0e5eae2a987d014ca AS docker-cli

FROM python:3.12.14-slim@sha256:f77ac9e44ae96ef2c90b8053ea08c31f8be030f824196b0ae4db6d462c84e51f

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
