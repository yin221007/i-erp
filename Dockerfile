# Stage 1: Build
FROM node:22.22-alpine AS build-stage

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

# 复制所有源代码
COPY . .

# 将镜像批次直接写入前端，便于判断是否仍在查看旧缓存。
ARG IERP_VERSION=local
ENV VITE_IERP_BUILD=$IERP_VERSION
# 执行生产环境构建
RUN npm run build

# Stage 2: Serve
FROM nginx:stable-alpine

# 从构建阶段复制编译产物到 Nginx 目录
COPY --from=build-stage /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/nginx.conf

# 暴露端口
EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
