FROM node:22-alpine

WORKDIR /app

# Install dependensi
COPY package*.json ./
RUN npm ci --omit=dev

# Copy source code
COPY . .

# Buat folder sesi dan beri izin baca/tulis penuh (kompatibel Hugging Face non-root user & Docker)
RUN mkdir -p /app/auth_info_baileys && chmod -R 777 /app

EXPOSE 3000 7860

ENV NODE_ENV=production

CMD ["node", "index.js"]
