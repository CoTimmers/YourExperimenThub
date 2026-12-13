# yeh-sandbox-base — base image `scientific-cpu-1` for researcher Python projects.
#
# Built by the executor (from its bundled copy of this directory) when the
# image is missing or its content hash changed; you can also prebuild it:
#   docker build -t yeh-sandbox-base:scientific-cpu-1 sandbox/
#
# Pinned to a Python PATCH release on purpose; the scientific stack is
# hash-locked (requirements.lock, regenerate with
# scripts/pin-sandbox-requirements.sh). CPU-only wheels; no GPU support.
# The digest pins the exact image; Dependabot proposes digest and patch
# updates (CONTRIBUTING.md "Dependencies and pins"). Any change to this file
# changes the base content hash, so executors rebuild the base at their next
# start.
FROM python:3.12.16-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016

# PYTHON* variables are ignored by `python -I` (the agent runs isolated), they
# are kept for the pip step below and for interactive debugging. The BLAS /
# OpenMP thread caps ARE honoured by the native libraries: one sandbox = one
# CPU, and surprise thread fan-out would only burn the researcher's budget.
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    OPENBLAS_NUM_THREADS=1 \
    OMP_NUM_THREADS=1 \
    MKL_NUM_THREADS=1 \
    NUMEXPR_NUM_THREADS=1 \
    VECLIB_MAXIMUM_THREADS=1

# The GNU OpenMP runtime: wheels such as lightgbm and xgboost link against
# libgomp.so.1 and do not bundle it (numpy/scipy/scikit-learn bring their own),
# so researcher environments with them would install but fail to import.
# Resolved from Debian at build time, like other OS packages (CONTRIBUTING.md
# "Not pinned").
RUN apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && apt-get install -y --no-install-recommends libgomp1 \
    && rm -rf /var/lib/apt/lists/*

# --require-hashes: only the exact, reviewed artifacts listed in the lock are
# accepted. --only-binary: never build from an sdist (no setup.py execution).
COPY requirements.lock /opt/yeh/requirements.lock
RUN pip install --no-cache-dir --require-hashes --only-binary=:all: -r /opt/yeh/requirements.lock \
    # Test suites of the scientific stack are dead weight in a sandbox image;
    # drop the `tests` directories (NOT `testing`: numpy.testing is a public
    # module scipy imports). Everything else stays byte-for-byte as published.
    && find /usr/local/lib/python3.12/site-packages -type d -name tests -prune -exec rm -rf {} + \
    && rm -rf /root/.cache

# The `yeh` SDK lives in site-packages so `python -I` (which ignores PYTHONPATH
# and the script directory) finds it. Researcher environments (yeh-env:<hash>)
# add ONE layer at /opt/env/site-packages; the .pth below puts it on sys.path
# when it exists (site.py skips missing directories), again independent of
# PYTHONPATH. Environment layers never contain a package the base already has
# (the executor refuses such builds), so the order does not matter.
COPY yeh /usr/local/lib/python3.12/site-packages/yeh
RUN printf '/opt/env/site-packages\n' > /usr/local/lib/python3.12/site-packages/zz-yeh-env.pth \
    && python -m compileall -q /usr/local/lib/python3.12/site-packages/yeh

# In-sandbox agent (JSON lines over stdin/stdout) and the environment build
# script. Both run with `python -I` and are the only entrypoints the executor
# ever invokes.
COPY agent/agent.py agent/build.py /opt/yeh/

# Non-root; the executor also passes --user explicitly. /work and /tmp are
# tmpfs mounts provided by the executor at run time (nothing here is writable).
RUN useradd --no-log-init --create-home --uid 10001 --shell /usr/sbin/nologin sandbox \
    && mkdir -p /work && chown 10001:10001 /work
USER 10001:10001
WORKDIR /work

LABEL yeh.base="1" \
      yeh.base.id="scientific-cpu-1"

CMD ["python", "-I", "/opt/yeh/agent.py", "--work", "/work/project"]
