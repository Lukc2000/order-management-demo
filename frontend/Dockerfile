FROM node:24-bookworm-slim

WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/package.json
COPY frontend/package.json frontend/package.json
RUN npm ci

COPY frontend/ frontend/

CMD ["npm", "run", "dev", "-w", "frontend", "--", "--host", "0.0.0.0", "--port", "5173", "--strictPort"]
