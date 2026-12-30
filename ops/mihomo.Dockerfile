FROM scratch
COPY mihomo /mihomo
COPY ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
USER 65532:65532
ENV GOMEMLIMIT=48MiB GOMAXPROCS=1
ENTRYPOINT ["/mihomo","-d","/tmp","-f","/run/secrets/config.yaml"]
