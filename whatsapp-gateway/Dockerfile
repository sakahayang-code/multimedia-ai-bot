FROM node:22-alpine

WORKDIR /app

# Install dependensi git dan sertifikat untuk Baileys libsignal
RUN apk add --no-cache git ca-certificates && \
    git config --global url."https://github.com/".insteadOf ssh://git@github.com/ && \
    git config --global url."https://".insteadOf git:// && \
    git config --global http.sslVerify false

COPY package*.json ./
RUN npm install --omit=dev

COPY . .

RUN mkdir -p /app/auth_info_baileys && chmod -R 777 /app

ENV PORT=7860
EXPOSE 7860 3000

ENV NODE_ENV=production

CMD ["node", "index.js"]
