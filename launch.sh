#!/bin/bash

echo " Modly — Production Launcher"
echo "================================"
echo

# Check Node.js
if ! command -v node &> /dev/null; then
    echo "[ERROR] Node.js is not installed or not in PATH."
    echo "        Download it from https://nodejs.org"
    exit 1
fi

# Install dependencies if node_modules is missing
if [ ! -d "node_modules" ]; then
    echo "[1/3] Installing dependencies..."
    npm install || { echo "[ERROR] npm install failed."; exit 1; }
    echo
fi

# Download the bundled Python runtime if it is missing; setup needs it
PYTHON_EMBED="resources/python-embed"
if [ ! -x "$PYTHON_EMBED/bin/python3" ] && [ ! -x "$PYTHON_EMBED/python.exe" ]; then
    echo "[2/3] Downloading the bundled Python runtime..."
    npm run prepare-resources || { echo "[ERROR] Could not download the bundled Python runtime."; exit 1; }
    echo
fi

# Build if out/ is missing
if [ ! -d "out" ]; then
    echo "[3/3] Building the app..."
    npm run build || { echo "[ERROR] Build failed."; exit 1; }
    echo
fi

# Launch
echo "Launching Modly..."
npm run preview
