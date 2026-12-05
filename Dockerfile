# 多阶段构建：Node 编译 → Nginx 托管静态产物
# 构建上下文为项目根目录：docker build -t dc-circuit-workbench .
FROM node:22-alpine AS builder

WORKDIR /app

# 国内构建可通过 --build-arg NPM_REGISTRY=https://registry.npmmirror.com 覆盖
ARG NPM_REGISTRY=https://registry.npmmirror.com
RUN npm config set registry ${NPM_REGISTRY}

# 优先拷贝依赖清单以利用层缓存（仓库已包含 package-lock.json）
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY tsconfig.json vite.config.ts index.html ./
COPY src ./src

# 类型检查 + 生产构建（产物在 /app/dist）
RUN npm run build

FROM nginx:1.27-alpine AS runtime
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1/ >/dev/null 2>&1 || exit 1
CMD ["nginx", "-g", "daemon off;"]
