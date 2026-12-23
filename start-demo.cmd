@echo off
rem Double-click to run Ride Mix locally in demo mode (no accounts needed).
cd /d "%~dp0"
start "" "http://127.0.0.1:5500/?demo=1"
node serve.mjs
