# Beldex node + view-only deposit wallet + bdxgate, for Railway (private network only).
#
# Mount a volume at /data (chain ~45 GB in Dec 2026 and growing; give it 80 GB).

# ---- bdxgate ----
FROM golang:1.23-alpine AS gate
WORKDIR /src
ENV CGO_ENABLED=0 GOTOOLCHAIN=local
COPY gate/ ./
RUN go build -trimpath -ldflags="-s -w" -o /out/bdxgate .

# ---- official Beldex release, pinned and checksum-verified ----
FROM debian:bookworm-slim AS beldex
ARG BELDEX_VERSION=v7.0.4
ARG BELDEX_SHA256=70844f56dedd23d6cd1908e1ee4358badfffb920fa6e7e5bcf4342d7cbac3b31
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl xz-utils && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL -o /tmp/beldex.tar.xz \
      "https://github.com/Beldex-Coin/beldex/releases/download/${BELDEX_VERSION}/beldex-linux-x86_64-${BELDEX_VERSION}.tar.xz" \
 && echo "${BELDEX_SHA256}  /tmp/beldex.tar.xz" | sha256sum -c - \
 && mkdir /opt/beldex && tar -xJf /tmp/beldex.tar.xz -C /opt/beldex --strip-components=1 \
      "beldex-linux-x86_64-${BELDEX_VERSION}/beldexd" "beldex-linux-x86_64-${BELDEX_VERSION}/beldex-wallet-rpc"

# ---- run ----
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl tini && rm -rf /var/lib/apt/lists/*
COPY --from=beldex /opt/beldex/beldexd /opt/beldex/beldex-wallet-rpc /usr/local/bin/
COPY --from=gate /out/bdxgate /usr/local/bin/bdxgate
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod 0755 /usr/local/bin/entrypoint.sh
# Only bdxgate listens beyond localhost (Railway injects PORT; private network only).
EXPOSE 8080
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/entrypoint.sh"]
