#!/bin/sh
cd "$(dirname "$0")" || exit 1
command -v npm >/dev/null || { echo "Install Node.js from https://nodejs.org first, then run this again."; exit 1; }
[ -d node_modules/electron ] || npm install || exit 1
npm start
