# Egress proxy for environment builds: a stdlib CONNECT proxy that only
# tunnels to pypi.org:443 and files.pythonhosted.org:443 (see proxy.py).
# Standard library only: nothing is installed. Base image pinned by digest
# (Dependabot proposes updates; CONTRIBUTING.md "Dependencies and pins").
FROM python:3.12.15-slim@sha256:a6e34c598f2467ed0e9a8d349809fcd8b5c603269512df273a0bb1784edc11b1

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
