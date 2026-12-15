FROM node:20-alpine
# Chromium + ffmpeg for the social-post renderer (services/social/studio.js):
# posts are drawn in Chrome from the landing ad studio, Reels encoded with ffmpeg.
# Noto Emoji so emoji in the mockups (🍲, 🎄) draw instead of a box.
RUN apk add --no-cache chromium ffmpeg nss freetype harfbuzz ca-certificates ttf-freefont font-noto font-noto-emoji
ENV CHROME_PATH=/usr/bin/chromium-browser
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
RUN mkdir -p uploads/qrcodes
EXPOSE 5000
CMD ["node", "index.js"]
