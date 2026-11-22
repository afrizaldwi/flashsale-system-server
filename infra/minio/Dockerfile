# syntax=docker/dockerfile:1
FROM golang:1.24-alpine AS go
ENV CGO_ENABLED=0
ENV GOMAXPROCS=3

FROM go AS server-build
RUN --mount=type=cache,id=flashsale-minio-mod,target=/go/pkg/mod,sharing=locked \
    --mount=type=cache,id=flashsale-minio-build,target=/root/.cache/go-build,sharing=locked \
    go install -p 3 -trimpath github.com/minio/minio@RELEASE.2025-10-15T17-29-55Z

FROM go AS client-build
RUN --mount=type=cache,id=flashsale-minio-mod,target=/go/pkg/mod,sharing=locked \
    --mount=type=cache,id=flashsale-minio-build,target=/root/.cache/go-build,sharing=locked \
    go install -p 3 -trimpath github.com/minio/mc@RELEASE.2025-08-13T08-35-41Z

FROM alpine:3.22 AS server
COPY --from=server-build /go/bin/minio /usr/local/bin/minio
ENV MINIO_UPDATE=off
ENTRYPOINT ["minio"]

FROM alpine:3.22 AS client
COPY --from=client-build /go/bin/mc /usr/local/bin/mc
ENTRYPOINT ["mc"]
