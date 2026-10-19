# Pinned to a patch release on purpose: the sandbox's safety depends on the
# exact stdlib/numpy attribute surface (see test_sandbox_surface.py). Bump the
# tag deliberately, re-run the recommender tests, review any surface drift.
# The digest pins the exact image (Debian packages included); Dependabot
# proposes digest and patch updates (CONTRIBUTING.md "Dependencies and pins").
FROM python:3.12.15-slim@sha256:a6e34c598f2467ed0e9a8d349809fcd8b5c603269512df273a0bb1784edc11b1

# HOST=0.0.0.0 is explicit here because main.py defaults to loopback: inside
# this container the API reaches the service over the internal network, and the
# container (non-root, read-only, no egress) is the boundary.
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HOST=0.0.0.0 \
    PORT=7010

# Pin BLAS/OpenMP thread pools to one thread: sandboxed researcher code runs
# under a strict CPU rlimit, and surprise thread fan-out would burn the budget
# without doing more useful work.
ENV OPENBLAS_NUM_THREADS=1 \
    OMP_NUM_THREADS=1 \
    MKL_NUM_THREADS=1 \
    NUMEXPR_NUM_THREADS=1 \
    VECLIB_MAXIMUM_THREADS=1

WORKDIR /app

# Install the allowlisted scientific stack first so source-only edits reuse
# the cached dependency layer. --require-hashes: only the exact, reviewed
# artifacts listed in requirements.txt are accepted.
COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir --require-hashes -r /app/requirements.txt

COPY main.py /app/main.py
COPY research_pipeline.py /app/research_pipeline.py
COPY sandbox_pool.py /app/sandbox_pool.py

# Researcher methods run in single-use, resource-limited forks of pre-started
# sandbox workers.  Keep the broker, the workers and every task process
# unprivileged as an additional containment boundary.
RUN useradd --no-log-init --create-home --uid 10001 recommender
USER recommender

EXPOSE 7010

CMD ["python", "/app/main.py"]
