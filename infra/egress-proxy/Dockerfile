# Egress proxy for environment builds: a stdlib CONNECT proxy that only
# tunnels to pypi.org:443 and files.pythonhosted.org:443 (see proxy.py).
# Standard library only: nothing is installed. Base image pinned by digest
# (Dependabot proposes updates; CONTRIBUTING.md "Dependencies and pins").
FROM python:3.12.16-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016

# Apply distribution security fixes published after the pinned base build.
RUN apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=3128

COPY proxy.py /app/proxy.py
# (`proxy` is a Debian built-in account; use a dedicated name.)
RUN useradd --no-log-init --create-home --uid 10003 --shell /usr/sbin/nologin egress
USER 10003:10003
WORKDIR /app
EXPOSE 3128

CMD ["python", "-I", "/app/proxy.py"]
