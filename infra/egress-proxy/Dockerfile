# Egress proxy for environment builds: a stdlib CONNECT proxy that only
# tunnels to pypi.org:443 and files.pythonhosted.org:443 (see proxy.py).
FROM python:3.12.14-slim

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
