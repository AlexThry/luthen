@echo off
REM Launcher Luthen pour Windows — double-cliquable depuis l'Explorateur.
REM Installe les deps si besoin, build si besoin, lance un noeud, ouvre le navigateur.
REM
REM Personnalisable via env : LUTHEN_NAME (nom du noeud), LUTHEN_WEB (port web).
REM Exemple :  set LUTHEN_WEB=8082 && set LUTHEN_NAME=bob && luthen.bat

setlocal enabledelayedexpansion
cd /d "%~dp0"

where node >nul 2>nul || (
  echo [luthen] Node.js requis - installe-le : https://nodejs.org ^(>= 20^)
  pause
  exit /b 1
)

REM Parametres : env prioritaire, sinon prompt avec defauts.
set "NAME=%LUTHEN_NAME%"
set "WEB=%LUTHEN_WEB%"
if "%NAME%"=="" set /p "NAME=Nom du noeud [moi] : "
if "%WEB%"=="" set /p "WEB=Port web [8080] : "
if "%NAME%"=="" set "NAME=moi"
if "%WEB%"=="" set "WEB=8080"
set /a P2P=%WEB%+10

REM Dependances + build (seulement si manquants).
if not exist node_modules (
  echo [luthen] Installation des dependances...
  call npm install || (echo [luthen] echec npm install & pause & exit /b 1)
)
if not exist dist\index.js (
  echo [luthen] Compilation...
  call npm run build || (echo [luthen] echec build & pause & exit /b 1)
)

set "NODE_NAME=%NAME%"
set "WEB_PORT=%WEB%"
set "P2P_PORT=%P2P%"
set "KEYS_DIR=.keys\%NAME%"

echo [luthen] Noeud "%NAME%" - UI http://localhost:%WEB%  (p2p tcp:%P2P%)
echo [luthen] Ferme cette fenetre ou Ctrl-C pour arreter.

REM Ouvre le navigateur apres un court delai (process separe), puis lance le noeud.
start "" /b cmd /c "timeout /t 2 >nul & start "" http://localhost:%WEB%"
node dist\index.js

endlocal
