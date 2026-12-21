
FROM node:22-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg python3 python3-pip ca-certificates git build-essential \
 && pip3 install --no-cache-dir --break-system-packages -U yt-dlp bgutil-ytdlp-pot-provider \
 && git clone --single-branch --branch 2.0.2 https://github.com/Brainicism/bgutil-ytdlp-pot-provider.git /opt/bgutil-ytdlp-pot-provider \
 && cd /opt/bgutil-ytdlp-pot-provider/server \
 && npm ci \
 && npx tsc \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY server.mjs package.json ./

ENV PORT=8787 TMP_DIR=/tmp/clipforge-jobs

EXPOSE 8787

USER node

CMD ["sh", "-c", "node /opt/bgutil-ytdlp-pot-provider/server/build/main.js & sleep 2; exec node server.mjs"]
