FROM mcr.microsoft.com/playwright:v1.51.1-noble

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci --omit=optional || npm install

COPY tsconfig.json ./
COPY src ./src
COPY config.example.json ./

ENV NODE_ENV=production
ENV BLINKIT_NO_SANDBOX=1

# Mount Linux-native .blinkit-profile/, data/, config.json, and .env at runtime.
# Authenticate on this Linux host directly (`docker compose run --rm blinkitbot npm run setup -- --cli-otp`).
CMD ["npm", "run", "start"]
