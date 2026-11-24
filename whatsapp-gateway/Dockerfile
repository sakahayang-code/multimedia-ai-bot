FROM node:22-alpine

WORKDIR /app

# Install dependensi
COPY package*.json ./
RUN npm ci --omit=dev

# Copy source code
COPY . .

# Buat folder sesi
RUN mkdir -p /app/auth_info_baileys

EXPOSE 3000

ENV PORT=3000
ENV NODE_ENV=production

CMD ["node", "index.js"]
