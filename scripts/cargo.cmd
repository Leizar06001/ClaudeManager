@echo off
rem Cargo avec tout ce qu'il ecrit sur D: (le disque C est presque plein).
set "ROOT=%~dp0.."
set "CARGO_HOME=%ROOT%\.cargo-home"
set "TEMP=%ROOT%\.tmp"
set "TMP=%ROOT%\.tmp"
if not exist "%TEMP%" mkdir "%TEMP%"
rem Le compilateur de ressources Windows (icone de l'exe), pris dans le SDK le plus recent.
if not defined RC for /d %%D in ("%ProgramFiles(x86)%\Windows Kits\10\bin\10.*") do if exist "%%D\x64\rc.exe" set "RC=%%D\x64\rc.exe"
cd /d "%ROOT%\src-tauri"
"%USERPROFILE%\.cargo\bin\cargo.exe" %*
