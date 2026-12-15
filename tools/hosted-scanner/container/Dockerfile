# syntax=docker/dockerfile:1
# Reviewed builder, used only for the static Go HTTP wrapper.
FROM golang@sha256:8bee1901f1e530bfb4a7850aa7a479d17ae3a18beb6e09064ed54cfd245b7191 AS build
WORKDIR /build
COPY go.mod ./
COPY main.go ./
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/kossilon-scanner .

# Exact locally exercised ClamAV image. Its bundled 1.4.7 signatures are pinned.
FROM clamav/clamav@sha256:e52e6f2993b54546561fc1f574e5ceba98c05f1b09fc74471f54297cabb3f89b
COPY --from=build /out/kossilon-scanner /usr/local/bin/kossilon-scanner
COPY e7-clamd.conf /etc/clamav/e7-clamd.conf
COPY e7-fictional-test.ndb /var/lib/clamav/e7-fictional-test.ndb
RUN chown clamav:clamav /var/lib/clamav/e7-fictional-test.ndb \
    && chmod 0444 /var/lib/clamav/e7-fictional-test.ndb
USER clamav
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=45s --retries=3 \
    CMD /bin/busybox wget -q -O /dev/null http://127.0.0.1:8080/health || exit 1
ENTRYPOINT ["/usr/local/bin/kossilon-scanner"]
