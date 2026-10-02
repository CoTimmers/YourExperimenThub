# Egress proxy for environment builds: a stdlib CONNECT proxy that only
# tunnels to pypi.org:443 and files.pythonhosted.org:443 (see proxy.py).
# Standard library only: nothing is installed. Base image pinned by digest
# (Dependabot proposes updates; CONTRIBUTING.md "Dependencies and pins").
FROM python:3.12.14-slim@sha256:f77ac9e44ae96ef2c90b8053ea08c31f8be030f824196b0ae4db6d462c84e51f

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
