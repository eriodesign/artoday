FROM node:24-alpine AS build
WORKDIR /src/mcp
COPY mcp/package*.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
WORKDIR /src/frontend
COPY frontend/package*.json ./
RUN npm ci --no-audit --no-fund
COPY mcp/ /src/mcp/
COPY frontend/ ./
ARG VITE_COLLAB_MODE=simple
ARG VITE_COLLAB_WS
RUN npm run build

FROM nginx:alpine
COPY docker/default.conf /etc/nginx/conf.d/default.conf
COPY --from=build /src/frontend/dist/ /usr/share/nginx/html/
