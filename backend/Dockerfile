# ---- build ----
FROM golang:1.23-alpine AS build
WORKDIR /src
ENV CGO_ENABLED=0 GOTOOLCHAIN=local
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN go build -trimpath -ldflags="-s -w" -o /out/server ./cmd/server

# ---- run ----
FROM alpine:3.20
RUN apk add --no-cache ca-certificates tzdata && adduser -D -H -u 10001 app
COPY --from=build /out/server /usr/local/bin/server
USER app
# Railway injects PORT; the server reads it (defaults to 8080).
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/server"]
