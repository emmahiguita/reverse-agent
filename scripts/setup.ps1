$ErrorActionPreference = "Stop"
Write-Host "Installing Node dependencies..."
npm install
Write-Host "Installing Playwright Chromium..."
npx playwright install chromium
Write-Host "Running complete validation (typecheck + unit + browser E2E)..."
npm run test:all
Write-Host "Setup complete."
