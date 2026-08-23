#!/usr/bin/env sh
set -eu
npm install
npx playwright install chromium
npm run test:all
printf '%s\n' 'Setup complete.'
