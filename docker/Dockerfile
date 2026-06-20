# Build multi-stage : compilation TS dans "build", image runtime légère ensuite.

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
COPY test ./test
RUN npm run build

# ---- Image runtime ----
FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
# Port web (UI/WS) et port libp2p (TCP).
EXPOSE 3000 4001
CMD ["node", "dist/index.js"]
