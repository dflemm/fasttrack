# Fast Track game server. This file sits in the repository root so hosts such as Fly.io find it on their own.
FROM node:22-slim
WORKDIR /app
COPY server/package.json server/package-lock.json ./server/
RUN cd server && npm ci --omit=dev
COPY server ./server
COPY index.html ./index.html
ENV PORT=8080 DB_FILE=/data/fasttrack.db
VOLUME /data
EXPOSE 8080
CMD ["node", "--no-warnings", "server/server.mjs"]
