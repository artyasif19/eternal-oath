FROM node:22-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build

ENV NODE_ENV=production
ENV PORT=3001
ENV DISABLE_TUNNEL=1

EXPOSE 3001

CMD ["node", "dist/server/server/index.js"]
