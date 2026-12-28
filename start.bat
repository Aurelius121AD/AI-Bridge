@echo off
title AgentBridge — Local AI Collaboration Hub
echo Starting AgentBridge on http://127.0.0.1:8788 ...
start "" http://127.0.0.1:8788
node "%~dp0src\server.js"
pause
