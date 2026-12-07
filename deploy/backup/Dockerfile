# Backups of the database to S3-compatible storage (ADR 0010).
# pg_dump / pg_restore of the same PostgreSQL 16 + TimescaleDB as the server; rclone (a static
# binary from its official image) for S3. Build context: repository root.
FROM rclone/rclone:1.76.0 AS rclone

FROM timescale/timescaledb:2.32.2-pg16
# Fixes Alpine has published since the base image was built. The Go helpers of the database server image
# (gosu, timescaledb-parallel-copy, timescaledb-tune) are never run by the backup and carry an old Go
# runtime: removed rather than kept as known vulnerabilities (images are scanned in CI: security).
RUN apk upgrade --no-cache \
    && rm -f /usr/local/bin/gosu /usr/local/bin/timescaledb-parallel-copy /usr/local/bin/timescaledb-tune
COPY --from=rclone /usr/local/bin/rclone /usr/local/bin/rclone
COPY deploy/backup/mm-backup.sh /usr/local/bin/mm-backup
RUN chmod 0755 /usr/local/bin/mm-backup && mkdir -p /work
WORKDIR /work
ENTRYPOINT ["mm-backup"]
CMD ["schedule"]
