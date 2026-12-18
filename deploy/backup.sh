#!/bin/sh
# Nightly database backup, keeps 14 days.
set -eu
cd /opt/maytha
docker exec maytha-db-1 pg_dump -U maytha -d maytha -Fc > backups/maytha-$(date +%F).dump
chmod 600 backups/*.dump
find backups -name "maytha-*.dump" -mtime +14 -delete
