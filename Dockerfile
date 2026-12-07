FROM node:22-alpine
RUN mkdir -p /data && chown node:node /data
WORKDIR /app
# .dockerignore lets in only package.json, LICENSE, the entrypoint, src, public, assets, scripts and
# replay, so the build works before replay/ exists.
COPY . .
# Build from this folder: from a parent folder, COPY . . would also take that folder's .env and data.
# Stops the build if the context was not this folder, or an env file or data/ got past .dockerignore.
RUN test -f src/server.js && test -f package.json && test -d assets/atlas && test -z "$(find . -name '.env*' -o -name '*.env' -o -path ./data)" || { echo 'Stopped: build from the longexposure folder, with no env file and no data/ in it.' >&2; exit 1; }
ENV HOST=0.0.0.0 PORT=3000 DATA_DIR=/data
VOLUME /data
EXPOSE 3000
# For plain Docker (Fly uses the check in fly.toml): /livez answers 200 while the server serves.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-3000}/livez" || exit 1
# Starts as root to hand /data to the node user, then runs the command as node.
# Replay instead of live: docker run -p 3000:3000 <image> node src/server.js --replay
ENTRYPOINT ["/bin/sh", "/app/docker-entrypoint.sh"]
CMD ["node", "src/server.js"]
