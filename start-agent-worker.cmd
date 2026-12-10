@echo off
chcp 65001 >nul
REM Sobe o agente local (OpenCode) que puxa os jobs da plataforma.
REM A chave NAO fica neste arquivo: gere no painel (Configuracoes > Agentes
REM locais) e informe abaixo, ou defina DSK_KEY no ambiente antes de rodar.

set "DSK_GATEWAY=https://agtoksezwxdkwazdaqyw.supabase.co/functions/v1/agent-gateway"
if not defined DSK_KEY (
  echo Defina DSK_KEY com a chave criada no painel antes de rodar este arquivo.
  echo Exemplo: set "DSK_KEY=dsk_..." ^&^& start-agent-worker.cmd
  exit /b 1
)
set "DSK_AGENT_NAME=OpenCode"
set "DSK_POLL_SECONDS=10"
set "HERMES_API_URL=http://127.0.0.1:8642"
REM chave e URL do Hermes vem do painel (Configuracoes > Hermes)
set "PATH=C:\Users\estud\AppData\Local\Hermes\tools\ffmpeg-9.0.1-win32-x64\bin;%PATH%"

cd /d "%~dp0"
"C:\Program Files\nodejs\node.exe" scripts\agent-worker.js >> worker.log 2>&1
