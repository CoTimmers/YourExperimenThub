FROM python:3.12-slim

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
# the cached dependency layer.
COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt

COPY main.py /app/main.py
COPY research_pipeline.py /app/research_pipeline.py

# Researcher filters run in short-lived constrained child processes.  Keep the
# broker and every child unprivileged as an additional containment boundary.
RUN useradd --no-log-init --create-home --uid 10001 recommender
USER recommender

EXPOSE 7010

CMD ["python", "/app/main.py"]
