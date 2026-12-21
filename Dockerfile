FROM node:20-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg python3 python3-pip ca-certificates \
 && pip3 install --no-cache-dir --break-system-packages -U yt-dlp \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY server.mjs package.json ./
ENV PORT=8787 TMP_DIR=/tmp/clipforge-jobs
EXPOSE 8787
USER node
CMD ["node", "server.mjs"]
