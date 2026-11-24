FROM node:22-alpine

WORKDIR /app

# Install dependensi (gunakan npm install agar tidak mewajibkan package-lock.json)
COPY package*.json ./
RUN npm install --omit=dev

# Copy source code
COPY . .

# Buat folder sesi dan beri izin baca/tulis penuh (kompatibel Hugging Face non-root user 1000 & Docker)
RUN mkdir -p /app/auth_info_baileys && chmod -R 777 /app

ENV PORT=7860
EXPOSE 7860 3000

ENV NODE_ENV=production

CMD ["node", "index.js"]
