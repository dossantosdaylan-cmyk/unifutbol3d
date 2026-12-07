#!/usr/bin/env bash
cd "$(dirname "$0")"
command -v node >/dev/null 2>&1 || { echo "[ERROR] Falta Node.js: https://nodejs.org"; exit 1; }
( sleep 1.5
  if command -v xdg-open >/dev/null 2>&1; then xdg-open "http://localhost:3000/juego.html?sala=LOCAL"; xdg-open "http://localhost:3000/control.html?sala=LOCAL"
  elif command -v open >/dev/null 2>&1; then open "http://localhost:3000/juego.html?sala=LOCAL"; open "http://localhost:3000/control.html?sala=LOCAL"; fi
) >/dev/null 2>&1 &
exec node server/server.js
