# Changelog

## 2026-12-13

- Updated backend, router, build, and test dependencies to fix published
  security advisories, including multipart parsing and collection validation.
- Migrated request validation to Zod 4 and retained normalized upload defaults
  and the API's validation error envelope.
- Updated the Node 22, Python 3.12, PostgreSQL 16, nginx, Docker CLI, and Caddy
  image pins. Python and TLS-edge builds now apply distribution security fixes.
- Replaced expired image-scanner exceptions with two scoped, reviewed Caddy
  module exceptions that expire on 2027-01-12.
- Updated the security scanner's locked certificate and file-lock dependencies.
- Corrected development runtime requirements, made local linting handle macOS
  Bash, and excluded legacy development databases from version control.
