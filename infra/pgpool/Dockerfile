FROM alpine:3.22

RUN apk add --no-cache pgpool postgresql16-client su-exec \
    && mkdir -p /etc/pgpool /var/run/pgpool /var/log/pgpool \
    && chown -R postgres:postgres /etc/pgpool /var/run/pgpool /var/log/pgpool

COPY entrypoint.sh /usr/local/bin/pgpool-entrypoint.sh
RUN chmod +x /usr/local/bin/pgpool-entrypoint.sh

EXPOSE 5432 9898
ENTRYPOINT ["/usr/local/bin/pgpool-entrypoint.sh"]
